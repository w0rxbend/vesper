package com.worxbend.vesper.file

import java.io.IOException
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.SecureRandom
import java.sql.DriverManager
import java.time.Duration
import java.util.HexFormat
import java.util.UUID
import java.util.concurrent.TimeUnit

import scala.annotation.tailrec

import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.S3Settings
import com.worxbend.vesper.StorageConfig
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.UploadMode

import software.amazon.awssdk.services.s3.model.CreateBucketRequest
import software.amazon.awssdk.services.s3.model.GetObjectRequest

/** Both upload modes against MinIO. Skips when Docker cannot start the container. */
class UploadS3Tests extends munit.FunSuite:
  private val RequestWait: Duration = Duration.ofSeconds(60)
  private val Bucket: String = "vesper"
  private val Region: String = "us-east-1"
  private val MinioImage: String =
    "cgr.dev/chainguard/minio@sha256:7cba7a29c46ea160cf4680fec4071732fb46837c2ef403bd322cd8ed8a7c2589"
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(180, "s")

  test("proxy mode stores a part through Vesper and the object in the bucket"):
    assume(dockerWorks, "Docker is absent; MinIO integration test skipped")
    val name = "vesper-minio-" + UUID.randomUUID().toString.take(8)
    try proxyRoundTrip(name)
    finally removeContainer(name)

  test("direct mode stores a part with a five-minute presigned URL"):
    assume(dockerWorks, "Docker is absent; MinIO integration test skipped")
    val name = "vesper-minio-" + UUID.randomUUID().toString.take(8)
    try directRoundTrip(name)
    finally removeContainer(name)

  private def proxyRoundTrip(name: String): Unit =
    val minio = startMinio(name)
    createBucket(minio.settings)
    val database = TestKit.tempDatabase()
    val config = AppConfig.local(database).copy(storage = StorageConfig.S3(minio.settings, UploadMode.Proxy))
    TestKit.withServer(config): server =>
      val stored = finish(server, proxyPart(server))
      assert(download(server, stored.cookie, stored.fileId).sameElements(PngBytes))
      assert(storedBytes(minio.settings, stored.fileId).sameElements(PngBytes))
      assert(!Files.exists(database.getParent.resolve("files").resolve(stored.fileId)))
      assertEquals(text(database, s"SELECT storage FROM message_files WHERE id = '${stored.fileId}'"), "s3")

  private def directRoundTrip(name: String): Unit =
    val minio = startMinio(name)
    createBucket(minio.settings)
    val database = TestKit.tempDatabase()
    val config = AppConfig.local(database).copy(storage = StorageConfig.S3(minio.settings, UploadMode.Direct))
    TestKit.withServer(config): server =>
      val stored = finish(server, directPart(server, minio.settings.secretKey))
      assert(download(server, stored.cookie, stored.fileId).sameElements(PngBytes))
      assert(storedBytes(minio.settings, stored.fileId).sameElements(PngBytes))

  private def proxyPart(server: TestKit.Server): (String, String, String) =
    val opened = begin(server)
    val signed = sign(server, opened)
    val url = ujson.read(signed.body())("parts")(0)("url").str
    assertEquals(url, s"/api/uploads/${opened.fileId}/parts/1")
    val written = server.putBytes(url, PngBytes, "application/octet-stream", opened.cookie)
    assertEquals(written.statusCode(), 204, written.body())
    (opened.cookie, opened.fileId, opened.messageId)

  private def directPart(server: TestKit.Server, secret: String): (String, String, String) =
    val opened = begin(server)
    val partPath = s"/api/uploads/${opened.fileId}/parts/1"
    val appPut = server.putBytes(partPath, PngBytes, "application/octet-stream", opened.cookie)
    assertEquals(appPut.statusCode(), 400, appPut.body())
    val signed = sign(server, opened)
    val url = ujson.read(signed.body())("parts")(0)("url").str
    assert(url.contains("X-Amz-Expires=300"))
    assert(!url.contains(secret))
    val request = HttpRequest
      .newBuilder(URI.create(url))
      .timeout(RequestWait)
      .PUT(HttpRequest.BodyPublishers.ofByteArray(PngBytes))
      .build()
    val written = TestKit.http.send(request, HttpResponse.BodyHandlers.ofString())
    assertEquals(written.statusCode(), 200, written.body())
    (opened.cookie, opened.fileId, opened.messageId)

  private def finish(server: TestKit.Server, opened: (String, String, String)): Saved =
    val (cookie, fileId, messageId) = opened
    val listed = server.get(s"/api/uploads/$fileId", cookie)
    assertEquals(listed.statusCode(), 200, listed.body())
    assertEquals(ujson.read(listed.body())("parts").arr.length, 1)
    val finished = server.post(s"/api/uploads/$fileId/complete", s"""{"messageId":"$messageId"}""", cookie)
    assertEquals(finished.statusCode(), 200, finished.body())
    Saved(cookie, fileId)

  private def begin(server: TestKit.Server): Opened =
    val ada = server.register("ada")
    val roomId = server.groupRoom(ada, "Night Watch")
    val posted = server.postText(ada, roomId, "see this")
    assertEquals(posted.statusCode(), 200, posted.body())
    val messageId = ujson.read(posted.body())("id").str
    val body = s"""{"roomId":"$roomId","name":"shot.png","byteSize":${PngBytes.length},"mediaType":"image/png"}"""
    val opened = server.post("/api/uploads", body, ada.cookie)
    assertEquals(opened.statusCode(), 200, opened.body())
    Opened(ada.cookie, ujson.read(opened.body())("id").str, messageId)

  private def sign(server: TestKit.Server, opened: Opened): HttpResponse[String] =
    server.post(s"/api/uploads/${opened.fileId}/parts", """{"numbers":[1]}""", opened.cookie)

  private def download(server: TestKit.Server, cookie: String, fileId: String): Array[Byte] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .GET()
      .build()
    val fetched = TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())
    val body = if fetched.statusCode() == 302 then followRedirect(fetched) else fetched
    assertEquals(body.statusCode(), 200)
    body.body()

  private def followRedirect(response: HttpResponse[Array[Byte]]): HttpResponse[Array[Byte]] =
    val location = response.headers().firstValue("location").orElse("")
    val request = HttpRequest.newBuilder(URI.create(location)).timeout(RequestWait).GET().build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())

  private def text(database: java.nio.file.Path, sql: String): String =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try
        val rows = statement.executeQuery(sql)
        try
          assert(rows.next())
          rows.getString(1)
        finally rows.close()
      finally statement.close()
    finally connection.close()

  private def dockerWorks: Boolean =
    try
      val process = new ProcessBuilder("docker", "info").redirectErrorStream(true).redirectOutput(discard).start()
      val finished = process.waitFor(10, TimeUnit.SECONDS)
      if !finished then process.destroyForcibly()
      finished && process.exitValue() == 0
    catch case _: IOException => false

  private def startMinio(name: String): RunningMinio =
    val accessKey = "vesper-test"
    val secretKey = randomSecret()
    val started = runMinio(name, accessKey, secretKey)
    if started.exitCode != 0 then failed("docker run", started.output)
    val port = publishedPort(name)
    waitUntilLive(port, 40)
    RunningMinio(S3Settings(URI.create("http://127.0.0.1:" + port), Region, Bucket, accessKey, secretKey, true))

  private def runMinio(name: String, accessKey: String, secretKey: String): CommandResult =
    command(
      "docker", "run", "-d", "--name", name, "--entrypoint", "/usr/bin/minio",
      "-p", "127.0.0.1::9000",
      "-e", "MINIO_ROOT_USER=" + accessKey,
      "-e", "MINIO_ROOT_PASSWORD=" + secretKey,
      MinioImage,
      "server", "/tmp/data", "--console-address", ":9001",
    )

  private def createBucket(settings: S3Settings): Unit =
    val client = S3BlobStore.openClient(settings)
    try client.createBucket(CreateBucketRequest.builder().bucket(settings.bucket).build())
    finally client.close()

  private def storedBytes(settings: S3Settings, fileId: String): Array[Byte] =
    val client = S3BlobStore.openClient(settings)
    try
      val body = client.getObject(GetObjectRequest.builder().bucket(settings.bucket).key(fileId).build())
      try body.readAllBytes()
      finally body.close()
    finally client.close()

  @tailrec
  private def waitUntilLive(port: Int, attemptsLeft: Int): Unit =
    if healthLive(port) then ()
    else if attemptsLeft == 0 then failed("minio", "did not become ready")
    else
      Thread.sleep(500)
      waitUntilLive(port, attemptsLeft - 1)

  private def healthLive(port: Int): Boolean =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/minio/health/live"))
      .timeout(Duration.ofSeconds(2))
      .GET()
      .build()
    try TestKit.http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode() == 200
    catch case _: IOException => false

  private def publishedPort(name: String): Int =
    val listed = command("docker", "port", name, "9000")
    if listed.exitCode != 0 then failed("docker port", listed.output)
    val line = listed.output.linesIterator.map(_.trim).find(_.nonEmpty).getOrElse("")
    line.split(':').last.toIntOption match
      case Some(port) => port
      case None => failed("docker port", listed.output)

  private def removeContainer(name: String): Unit =
    val removed = command("docker", "rm", "-f", name)
    val missing = removed.output.contains("No such container")
    if removed.exitCode != 0 && !missing then failed("docker rm", removed.output)

  private def command(args: String*): CommandResult =
    val process = new ProcessBuilder(args*).redirectErrorStream(true).start()
    val output = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8)
    val finished = process.waitFor(60, TimeUnit.SECONDS)
    if !finished then
      process.destroyForcibly()
      CommandResult(1, "timed out")
    else CommandResult(process.exitValue(), output)

  private def randomSecret(): String =
    val bytes = new Array[Byte](24)
    new SecureRandom().nextBytes(bytes)
    HexFormat.of().formatHex(bytes)

  private def failed(commandName: String, output: String): Nothing =
    throw new IllegalStateException(commandName + " failed: " + output.take(400))

  private def discard: ProcessBuilder.Redirect = ProcessBuilder.Redirect.DISCARD

  private final class RunningMinio(val settings: S3Settings)
  private final class CommandResult(val exitCode: Int, val output: String)
  private final class Opened(val cookie: String, val fileId: String, val messageId: String)
  private final class Saved(val cookie: String, val fileId: String)
