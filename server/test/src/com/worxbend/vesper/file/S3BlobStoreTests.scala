package com.worxbend.vesper.file

import java.io.IOException
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.SecureRandom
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

/** Object storage through BlobStore. Skips when Docker cannot start MinIO. */
class S3BlobStoreTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(60)
  private val Boundary = "vesper-boundary"
  private val Bucket = "vesper"
  private val Region = "us-east-1"
  private val MinioImage =
    "cgr.dev/chainguard/minio@sha256:7cba7a29c46ea160cf4680fec4071732fb46837c2ef403bd322cd8ed8a7c2589"
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(180, "s")

  test("a file round-trips through object storage"):
    assume(dockerWorks, "Docker is absent; MinIO integration test skipped")
    val name = "vesper-minio-" + UUID.randomUUID().toString.take(8)
    try roundTrip(name)
    finally removeContainer(name)

  private def roundTrip(name: String): Unit =
    val minio = startMinio(name)
    createBucket(minio.settings)
    val database = TestKit.tempDatabase()
    val config = AppConfig.local(database).copy(storage = StorageConfig.S3(minio.settings, UploadMode.Proxy))
    TestKit.withServer(config): server =>
      val fileId = uploadPng(server)
      val ada = TestKit.Member("", server.signIn("ada@example.com"))
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(fetched.body().sameElements(PngBytes))
      assert(storedBytes(minio.settings, fileId).sameElements(PngBytes))
      assert(!Files.exists(database.getParent.resolve("files").resolve(fileId)))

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
    val endpoint = URI.create("http://127.0.0.1:" + port)
    RunningMinio(name, S3Settings(endpoint, Region, Bucket, accessKey, secretKey, true))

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
      val request = GetObjectRequest.builder().bucket(settings.bucket).key(fileId).build()
      val body = client.getObject(request)
      try body.readAllBytes()
      finally body.close()
    finally client.close()

  private def uploadPng(server: TestKit.Server): String =
    val ada = server.register("ada")
    val roomId = server.groupRoom(ada, "Night Watch")
    val posted = server.postText(ada, roomId, "see this")
    assertEquals(posted.statusCode(), 200, posted.body())
    val messageId = ujson.read(posted.body())("id").str
    val uploaded = upload(server, ada.cookie, roomId, messageId)
    assertEquals(uploaded.statusCode(), 200, uploaded.body())
    ujson.read(uploaded.body())("id").str

  private def upload(
    server: TestKit.Server,
    cookie: String,
    roomId: String,
    messageId: String,
  ): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(server.url(s"/api/rooms/$roomId/messages/$messageId/files"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .header("content-type", "multipart/form-data; boundary=" + Boundary)
      .POST(HttpRequest.BodyPublishers.ofByteArray(multipart))
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofString())

  private def multipart: Array[Byte] =
    val head = ("--" + Boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"shot.png\"\r\n" +
      "Content-Type: image/png\r\n\r\n").getBytes(StandardCharsets.UTF_8)
    val tail = ("\r\n--" + Boundary + "--\r\n").getBytes(StandardCharsets.UTF_8)
    head ++ PngBytes ++ tail

  private def download(server: TestKit.Server, cookie: String, fileId: String): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .GET()
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())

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

  private final class RunningMinio(val name: String, val settings: S3Settings)
  private final class CommandResult(val exitCode: Int, val output: String)
