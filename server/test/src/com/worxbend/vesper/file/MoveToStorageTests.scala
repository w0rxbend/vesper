package com.worxbend.vesper.file

import java.io.IOException
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.security.SecureRandom
import java.sql.DriverManager
import java.time.Duration
import java.util.HexFormat
import java.util.UUID
import java.util.concurrent.TimeUnit

import scala.annotation.tailrec

import com.worxbend.vesper.App
import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.S3Settings
import com.worxbend.vesper.StorageConfig
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.UploadMode

import software.amazon.awssdk.services.s3.model.CreateBucketRequest
import software.amazon.awssdk.services.s3.model.GetObjectRequest

/** Copies disk files into MinIO. Skips when Docker cannot start the container. */
class MoveToStorageTests extends munit.FunSuite:
  private val RequestWait: Duration = Duration.ofSeconds(60)
  private val Bucket: String = "vesper"
  private val Region: String = "us-east-1"
  private val MinioImage: String =
    "cgr.dev/chainguard/minio@sha256:7cba7a29c46ea160cf4680fec4071732fb46837c2ef403bd322cd8ed8a7c2589"
  private val PngMagic: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(180, "s")

  test("disk storage is refused by name"):
    val database = TestKit.tempDatabase()
    val refused = intercept[IllegalArgumentException](App.moveFiles(AppConfig.local(database)))
    assert(refused.getMessage.contains("VESPER_STORAGE"))

  test("a mixed move copies disk files, reports failures, and a second run changes nothing"):
    assume(dockerWorks, "Docker is absent; MinIO integration test skipped")
    val name = "vesper-minio-" + UUID.randomUUID().toString.take(8)
    try moveMixed(name)
    finally removeContainer(name)

  private def moveMixed(name: String): Unit =
    val minio = startMinio(name)
    createBucket(minio.settings)
    val database = TestKit.tempDatabase()
    val placed = placeFiles(database)
    val blobs = S3BlobStore.open(minio.settings, UploadMode.Proxy)
    try
      arrange(database, placed, blobs)
      runMoves(minio.settings, database, placed, blobs)
    finally blobs.close()

  private def placeFiles(database: Path): Vector[Sample] =
    TestKit.withServer(AppConfig.local(database)): server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "see this")
      assertEquals(posted.statusCode(), 200, posted.body())
      val messageId = ujson.read(posted.body())("id").str
      val postedTo = Posted(server, ada.cookie, roomId, messageId)
      Role.values.toVector.map(role => storeSample(postedTo, role))

  private def storeSample(posted: Posted, role: Role): Sample =
    val bytes = png(role.ordinal.toByte)
    val uploaded = upload(posted, bytes)
    assertEquals(uploaded.statusCode(), 200, uploaded.body())
    Sample(role, ujson.read(uploaded.body())("id").str, bytes)

  private def upload(posted: Posted, bytes: Array[Byte]): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(posted.server.url(s"/api/rooms/${posted.roomId}/messages/${posted.messageId}/files"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + posted.cookie)
      .header("content-type", "multipart/form-data; boundary=vesper-boundary")
      .POST(HttpRequest.BodyPublishers.ofByteArray(multipart(bytes)))
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofString())

  private def arrange(database: Path, placed: Vector[Sample], blobs: S3BlobStore): Unit =
    val kept = sample(placed, Role.Kept)
    blobs.putFromPath(kept.id, diskPath(database, kept.id))
    markStored(database, kept.id)
    Files.delete(diskPath(database, kept.id))
    Files.delete(diskPath(database, sample(placed, Role.Missing).id))
    Files.write(avatarPath(database), AvatarBytes)

  private def runMoves(settings: S3Settings, database: Path, placed: Vector[Sample], blobs: S3BlobStore): Unit =
    val world = MoveWorld(s3Config(database, settings), settings, placed, blobs)
    checkRuns(world, scripted(blobs, placed))

  private def s3Config(database: Path, settings: S3Settings): AppConfig =
    AppConfig.local(database).copy(storage = StorageConfig.S3(settings, UploadMode.Proxy))

  private def checkRuns(world: MoveWorld, archive: ObjectArchive): Unit =
    val first = App.moveStoredFiles(world.config, archive)
    assertRun(world, first, 1, 1)
    val second = App.moveStoredFiles(world.config, archive)
    assertRun(world, second, 0, 2)
    assertDownload(world.config, sample(world.placed, Role.Moving))

  private def scripted(blobs: S3BlobStore, placed: Vector[Sample]): ObjectArchive =
    new ScriptedArchive(blobs, sample(placed, Role.Interrupted).id, sample(placed, Role.Mismatched).id)

  private def assertRun(world: MoveWorld, report: MoveReport, moved: Int, unchanged: Int): Unit =
    assertEquals(report.moved, moved)
    assertEquals(report.unchanged, unchanged)
    assertFailures(report, world.placed)
    assertSettled(world)
    assert(!MoveReport.text(report).contains(world.settings.secretKey))

  private def assertFailures(report: MoveReport, placed: Vector[Sample]): Unit =
    assertEquals(reason(report, sample(placed, Role.Missing).id), "disk file missing")
    assertEquals(reason(report, sample(placed, Role.Interrupted).id), "storage copy failed")
    assertEquals(reason(report, sample(placed, Role.Mismatched).id), "stored copy does not match")
    assert(!report.failed.exists(_.fileId == sample(placed, Role.Moving).id))
    assert(!report.failed.exists(_.fileId == sample(placed, Role.Kept).id))

  private def assertSettled(world: MoveWorld): Unit =
    val database = world.config.database
    assertStored(database, world.settings, sample(world.placed, Role.Kept))
    assertStored(database, world.settings, sample(world.placed, Role.Moving))
    assertCopiedAndKept(database, world.settings, sample(world.placed, Role.Interrupted))
    assertStillDisk(database, sample(world.placed, Role.Mismatched))
    assert(world.blobs.objectBytes(sample(world.placed, Role.Mismatched).id).isEmpty)
    assertMissing(database, world, sample(world.placed, Role.Missing))
    assert(Files.readAllBytes(avatarPath(database)).sameElements(AvatarBytes))

  private def assertMissing(database: Path, world: MoveWorld, missing: Sample): Unit =
    assertEquals(column(database, storageOf(missing.id)), "disk")
    assert(!Files.exists(diskPath(database, missing.id)))
    assert(world.blobs.objectBytes(missing.id).isEmpty)

  private def assertCopiedAndKept(database: Path, settings: S3Settings, interrupted: Sample): Unit =
    assertStillDisk(database, interrupted)
    assert(objectBytes(settings, interrupted.id).sameElements(interrupted.bytes))

  private def assertStored(database: Path, settings: S3Settings, stored: Sample): Unit =
    assertEquals(column(database, storageOf(stored.id)), "s3")
    assertEquals(column(database, keyOf(stored.id)), stored.id)
    assert(!Files.exists(diskPath(database, stored.id)))
    assert(objectBytes(settings, stored.id).sameElements(stored.bytes))

  private def assertStillDisk(database: Path, sample: Sample): Unit =
    assertEquals(column(database, storageOf(sample.id)), "disk")
    assertEquals(column(database, keyOf(sample.id)), "")
    assert(Files.readAllBytes(diskPath(database, sample.id)).sameElements(sample.bytes))

  private def assertDownload(config: AppConfig, moving: Sample): Unit =
    TestKit.withServer(config): server =>
      val ada = TestKit.Member("", server.signIn("ada@example.com"))
      val fetched = download(server, ada.cookie, moving.id)
      assertEquals(fetched.statusCode(), 200)
      assert(fetched.body().sameElements(moving.bytes))

  private def reason(report: MoveReport, fileId: String): String =
    report.failed.find(_.fileId == fileId).fold("")(_.reason)

  private def sample(placed: Vector[Sample], role: Role): Sample =
    placed.find(_.role == role).getOrElse(throw new IllegalStateException("Sample " + role + " was not uploaded."))

  private def markStored(database: Path, fileId: String): Unit =
    TestKit.execute(
      database,
      "UPDATE message_files SET storage = 's3', storage_key = '" + fileId + "' WHERE id = '" + fileId + "'",
    )

  private def storageOf(fileId: String): String =
    "SELECT storage FROM message_files WHERE id = '" + fileId + "'"

  private def keyOf(fileId: String): String =
    "SELECT storage_key FROM message_files WHERE id = '" + fileId + "'"

  private def column(database: Path, sql: String): String =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try readColumn(statement, sql)
      finally statement.close()
    finally connection.close()

  private def readColumn(statement: java.sql.Statement, sql: String): String =
    val rows = statement.executeQuery(sql)
    try
      assert(rows.next())
      rows.getString(1)
    finally rows.close()

  private def diskPath(database: Path, fileId: String): Path =
    database.getParent.resolve("files").resolve(fileId)

  private def avatarPath(database: Path): Path =
    database.getParent.resolve("files").resolve("avatar-not-a-message")

  private def png(mark: Byte): Array[Byte] =
    PngMagic :+ mark

  private def multipart(bytes: Array[Byte]): Array[Byte] =
    val head = ("--vesper-boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"shot.png\"\r\n" +
      "Content-Type: image/png\r\n\r\n").getBytes(StandardCharsets.UTF_8)
    val tail = "\r\n--vesper-boundary--\r\n".getBytes(StandardCharsets.UTF_8)
    head ++ bytes ++ tail

  private def download(server: TestKit.Server, cookie: String, fileId: String): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .GET()
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())

  private def objectBytes(settings: S3Settings, key: String): Array[Byte] =
    val client = S3BlobStore.openClient(settings)
    try
      val body = client.getObject(GetObjectRequest.builder().bucket(settings.bucket).key(key).build())
      try body.readAllBytes()
      finally body.close()
    finally client.close()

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

  private val AvatarBytes: Array[Byte] = "avatar".getBytes(StandardCharsets.UTF_8)

  private enum Role:
    case Kept, Moving, Missing, Interrupted, Mismatched

  private final case class Sample(role: Role, id: String, bytes: Array[Byte])
  private final case class Posted(server: TestKit.Server, cookie: String, roomId: String, messageId: String)
  private final case class MoveWorld(
    config: AppConfig,
    settings: S3Settings,
    placed: Vector[Sample],
    blobs: S3BlobStore,
  )
  private final class RunningMinio(val settings: S3Settings)
  private final class CommandResult(val exitCode: Int, val output: String)

  /**
   * One copy is interrupted after the bytes land, and one stored digest does not match.
   * Both must leave the disk file in place.
   */
  private final class ScriptedArchive(inner: ObjectArchive, interrupt: String, mismatch: String) extends ObjectArchive:
    def putFromPath(key: String, path: Path): Unit =
      inner.putFromPath(key, path)
      if key == interrupt then throw new IOException("simulated")

    def objectSize(key: String): Long =
      inner.objectSize(key)

    def objectSha256(key: String): String =
      if key == mismatch then MismatchDigest else inner.objectSha256(key)

    def deleteObject(key: String): Unit =
      inner.deleteObject(key)

    private val MismatchDigest: String = "0" * 64
