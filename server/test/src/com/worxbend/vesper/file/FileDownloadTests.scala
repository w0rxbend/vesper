package com.worxbend.vesper.file

import java.net.URI
import java.net.URLDecoder
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.security.SecureRandom
import java.time.Duration
import java.util.HexFormat
import java.util.UUID

import scala.util.Using

import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.ProbeBucket
import com.worxbend.vesper.S3Settings
import com.worxbend.vesper.StorageConfig
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.UploadMode

/** Download headers: presigned redirect, disposition, and disk ranges. */
class FileDownloadTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(60)
  private val Boundary = "vesper-boundary"
  private val AccessKey = "vesper-test"
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a disk range returns the first requested bytes"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val fileId = storePng(server, ada)
      val ranged = downloadRange(server, ada.cookie, fileId, "bytes=0-3")
      assertEquals(ranged.statusCode(), 206)
      assertEquals(header(ranged, "content-range"), "bytes 0-3/" + PngBytes.length.toString)
      assert(header(ranged, "content-type").startsWith("image/png"))
      assertEquals(header(ranged, "x-content-type-options"), "nosniff")
      assert(header(ranged, "content-disposition").startsWith("inline"))
      assert(ranged.body().sameElements(PngBytes.take(4)))

  test("a stored video type downloads inline"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val fileId = storePng(server, ada)
      server.execute("UPDATE message_files SET media_type = 'video/mp4' WHERE id = '" + fileId + "'")
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(header(fetched, "content-type").startsWith("video/mp4"))
      assert(header(fetched, "content-disposition").startsWith("inline"))
      assert(header(fetched, "content-security-policy").contains("sandbox"))

  test("a stored audio type downloads inline"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val fileId = storePng(server, ada)
      server.execute("UPDATE message_files SET media_type = 'audio/mpeg' WHERE id = '" + fileId + "'")
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(header(fetched, "content-type").startsWith("audio/mpeg"))
      assert(header(fetched, "content-disposition").startsWith("inline"))

  test("a stored html type downloads as an octet-stream attachment"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val fileId = storePng(server, ada)
      server.execute("UPDATE message_files SET media_type = 'text/html' WHERE id = '" + fileId + "'")
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(header(fetched, "content-type").startsWith("application/octet-stream"))
      assert(!header(fetched, "content-type").contains("html"))
      assert(header(fetched, "content-disposition").startsWith("attachment"))

  test("an unknown type downloads as an attachment"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val fileId = storeNotes(server, ada)
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(header(fetched, "content-type").startsWith("application/octet-stream"))
      assert(header(fetched, "content-disposition").startsWith("attachment"))
      assert(header(fetched, "content-disposition").contains("notes.bin"))

  test("direct mode redirects to a five-minute presigned get"):
    val secret = randomSecret()
    withDirect(secret): (server, _) =>
      val ada = server.register("ada")
      val fileId = insertRow(server, ada, "shot.png", "image/png")
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 302)
      val location = header(fetched, "location")
      assert(location.contains("X-Amz-Expires=300"))
      assert(location.contains("X-Amz-SignedHeaders=host"))
      assert(!location.contains(secret))
      assert(!new String(fetched.body(), StandardCharsets.UTF_8).contains(location))
      assert(queryValue(location, "response-content-disposition").startsWith("inline"))
      assert(queryValue(location, "response-content-disposition").contains("shot.png"))
      assertEquals(queryValue(location, "response-content-type"), "image/png")

  test("direct mode sends an unknown file as an attachment url"):
    val secret = randomSecret()
    withDirect(secret): (server, _) =>
      val ada = server.register("ada")
      val fileId = insertRow(server, ada, "notes.bin", "application/octet-stream")
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 302)
      val disposition = queryValue(header(fetched, "location"), "response-content-disposition")
      assert(disposition.startsWith("attachment"))
      assert(disposition.contains("notes.bin"))
      assertEquals(queryValue(header(fetched, "location"), "response-content-type"), "application/octet-stream")

  test("a non-member gets 403 and no storage url"):
    val secret = randomSecret()
    withDirect(secret): (server, endpoint) =>
      val ada = server.register("ada")
      val outsider = server.register("cyo")
      val fileId = insertRow(server, ada, "shot.png", "image/png")
      val refused = download(server, outsider.cookie, fileId)
      assertEquals(refused.statusCode(), 403)
      assertEquals(header(refused, "location"), "")
      val body = new String(refused.body(), StandardCharsets.UTF_8)
      assert(!body.contains("X-Amz-"))
      assert(!body.contains(secret))
      assert(!body.contains(endpoint))

  private def withDirect[A](secret: String)(check: (TestKit.Server, String) => A): A =
    Using.resource(ProbeBucket.open()): bucket =>
      val config = s3Config(bucket.endpoint, secret, UploadMode.Direct)
      TestKit.withServer(config)(server => check(server, bucket.endpoint))

  private def s3Config(endpoint: String, secret: String, mode: UploadMode): AppConfig =
    val settings = S3Settings(URI.create(endpoint), ProbeBucket.Region, "vesper", AccessKey, secret, true)
    AppConfig.local(TestKit.tempDatabase()).copy(storage = StorageConfig.S3(settings, mode))

  private def storePng(server: TestKit.Server, member: TestKit.Member): String =
    upload(server, member, "shot.png", "image/png", PngBytes)

  private def storeNotes(server: TestKit.Server, member: TestKit.Member): String =
    upload(server, member, "notes.bin", "application/octet-stream", "plain notes\n".getBytes(StandardCharsets.UTF_8))

  private def upload(
    server: TestKit.Server,
    member: TestKit.Member,
    fileName: String,
    mediaType: String,
    bytes: Array[Byte],
  ): String =
    val roomId = server.groupRoom(member, "Night Watch")
    val posted = server.postText(member, roomId, "see this")
    assertEquals(posted.statusCode(), 200, posted.body())
    val messageId = ujson.read(posted.body())("id").str
    val uploaded = postFile(server, member.cookie, roomId, messageId, fileName, mediaType, bytes)
    assertEquals(uploaded.statusCode(), 200, uploaded.body())
    ujson.read(uploaded.body())("id").str

  private def insertRow(server: TestKit.Server, member: TestKit.Member, fileName: String, mediaType: String): String =
    val roomId = server.groupRoom(member, "Night Watch")
    val posted = server.postText(member, roomId, "see this")
    assertEquals(posted.statusCode(), 200, posted.body())
    val messageId = ujson.read(posted.body())("id").str
    val fileId = UUID.randomUUID().toString
    server.execute(
      "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size, storage, storage_key) " +
        "VALUES ('" + fileId + "', '" + messageId + "', '" + fileName + "', '" + mediaType + "', 4, 's3', '" +
        fileId + "')",
    )
    fileId

  private def postFile(
    server: TestKit.Server,
    cookie: String,
    roomId: String,
    messageId: String,
    fileName: String,
    mediaType: String,
    bytes: Array[Byte],
  ): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(server.url(s"/api/rooms/$roomId/messages/$messageId/files"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .header("content-type", "multipart/form-data; boundary=" + Boundary)
      .POST(HttpRequest.BodyPublishers.ofByteArray(multipart(fileName, mediaType, bytes)))
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofString())

  private def multipart(fileName: String, mediaType: String, bytes: Array[Byte]): Array[Byte] =
    val head = ("--" + Boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"" + fileName + "\"\r\n" +
      "Content-Type: " + mediaType + "\r\n\r\n").getBytes(StandardCharsets.UTF_8)
    val tail = ("\r\n--" + Boundary + "--\r\n").getBytes(StandardCharsets.UTF_8)
    head ++ bytes ++ tail

  private def download(server: TestKit.Server, cookie: String, fileId: String): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .GET()
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())

  private def downloadRange(
    server: TestKit.Server,
    cookie: String,
    fileId: String,
    range: String,
  ): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .header("range", range)
      .GET()
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())

  private def queryValue(url: String, name: String): String =
    val query = Option(URI.create(url).getRawQuery).getOrElse("")
    query.split('&').iterator.map(_.split("=", 2)).collectFirst {
      case Array(key, raw) if key == name => URLDecoder.decode(raw, StandardCharsets.UTF_8)
    }.getOrElse("")

  private def header(response: HttpResponse[?], name: String): String =
    response.headers().firstValue(name).orElse("")

  private def randomSecret(): String =
    val bytes = new Array[Byte](24)
    new SecureRandom().nextBytes(bytes)
    HexFormat.of().formatHex(bytes)
