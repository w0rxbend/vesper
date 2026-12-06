package com.worxbend.vesper.file

import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.sql.DriverManager
import java.time.Duration

import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.TestKit

/** Upload sessions on a real server and a real SQLite file. */
class UploadSessionTests extends munit.FunSuite:
  private val RequestWait: Duration = Duration.ofSeconds(60)
  private val Boundary: String = "vesper-boundary"
  private val Mebibyte: Int = 1024 * 1024
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("creating a session returns its id and part plan"):
    TestKit.withServer: server =>
      val opened = open(server, PngBytes.length.toLong, "shot.png", "image/png")
      assertEquals(opened.statusCode(), 200, opened.body())
      val json = ujson.read(opened.body())
      assert(json("id").str.nonEmpty)
      assertEquals(json("partSize").num.toLong, PartPlan.MinPartBytes)
      assertEquals(json("partCount").num.toInt, 1)

  test("a declared size over 25 MB is accepted when the file cap is unset"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val opened = create(server, ada, roomId, "wide.png", 26L * Mebibyte, "image/png")
      assertEquals(opened.statusCode(), 200, opened.body())
      assertEquals(ujson.read(opened.body())("partCount").num.toInt, 4)

  test("a 10 GiB session opens on the default budget and lists no parts"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val tenGibibytes = 10L * 1024L * 1024L * 1024L
      val opened = create(server, ada, roomId, "film.bin", tenGibibytes, "application/octet-stream")
      assertEquals(opened.statusCode(), 200, opened.body())
      val id = ujson.read(opened.body())("id").str
      assertEquals(ujson.read(opened.body())("partSize").num.toLong, PartPlan.MinPartBytes)
      val listed = server.get(s"/api/uploads/$id", ada.cookie)
      assertEquals(listed.statusCode(), 200, listed.body())
      val listedBody = ujson.read(listed.body())
      assertEquals(listedBody("byteSize").num.toLong, tenGibibytes)
      assertEquals(listedBody("parts").arr.length, 0)

  test("a declared size over the file cap is refused"):
    val database = TestKit.tempDatabase()
    val config = AppConfig.local(database).copy(maxFileBytes = 10L)
    TestKit.withServer(config): server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val opened = create(server, ada, roomId, "wide.png", 11L, "image/png")
      assertEquals(opened.statusCode(), 413, opened.body())
      assertEquals(ujson.read(opened.body())("error").str, "too_large")

  test("a proxy part larger than 64 MB is refused"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val size = PartPlan.ProxyPartMaxBytes * PartPlan.PartSlots + 1L
      val opened = create(server, ada, roomId, "wide.bin", size, "application/octet-stream")
      assertEquals(opened.statusCode(), 413, opened.body())
      assertEquals(ujson.read(opened.body())("error").str, "too_large")

  test("a blocked file name is refused and stores nothing"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val opened = create(server, ada, roomId, "page.html", PngBytes.length.toLong, "image/png")
      assertEquals(opened.statusCode(), 415, opened.body())
      assertEquals(count(server, "SELECT COUNT(*) FROM uploads"), 0L)

  test("an account that is not in the room cannot create a session"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val roomId = server.groupRoom(ada, "Night Watch")
      val opened = create(server, bea, roomId, "shot.png", PngBytes.length.toLong, "image/png")
      assertEquals(opened.statusCode(), 403, opened.body())

  test("a missing session cookie cannot create a session"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val body = sessionBody(roomId, "shot.png", PngBytes.length.toLong, "image/png")
      val opened = server.post("/api/uploads", body, "")
      assertEquals(opened.statusCode(), 401, opened.body())

  test("another member cannot list a session"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      val listed = server.get(s"/api/uploads/$id", bea.cookie)
      assertEquals(listed.statusCode(), 403, listed.body())

  test("another member cannot sign parts"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      val signed = sign(server, bea, id, "1")
      assertEquals(signed.statusCode(), 403, signed.body())

  test("another member cannot complete a session"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      val posted = server.postText(bea, roomId, "mine")
      val messageId = ujson.read(posted.body())("id").str
      val finished = complete(server, bea, id, messageId)
      assertEquals(finished.statusCode(), 403, finished.body())

  test("another member cannot abort a session"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      val removed = server.delete(s"/api/uploads/$id", bea.cookie)
      assertEquals(removed.statusCode(), 403, removed.body())
      assertEquals(count(server, s"SELECT COUNT(*) FROM uploads WHERE id = '$id'"), 1L)

  test("another member cannot write a part"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      val written = putPart(server, bea, id, 1, PngBytes)
      assertEquals(written.statusCode(), 403, written.body())

  test("part number zero is rejected"):
    TestKit.withServer: server =>
      val opened = open(server, PngBytes.length.toLong, "shot.png", "image/png")
      val signed = sign(server, owner(server, opened), sessionId(opened), "0")
      assertEquals(signed.statusCode(), 400, signed.body())

  test("a part number past the plan is rejected"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val opened = create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png")
      val signed = sign(server, ada, sessionId(opened), "2")
      assertEquals(signed.statusCode(), 400, signed.body())

  test("a proxy part of the wrong size is rejected"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val id = sessionId(create(server, ada, roomId, "shot.png", 1L, "image/png"))
      val written = putPart(server, ada, id, 1, PngBytes)
      assertEquals(written.statusCode(), 400, written.body())

  test("a resumed upload attaches only after every part is stored"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "see this")
      val messageId = ujson.read(posted.body())("id").str
      val total = Mebibyte * 8 + 1
      val bytes = new Array[Byte](total)
      val id = sessionId(create(server, ada, roomId, "note.bin", total.toLong, "application/octet-stream"))
      assertEquals(putPart(server, ada, id, 1, bytes.take(Mebibyte * 8)).statusCode(), 204)
      val listed = server.get(s"/api/uploads/$id", ada.cookie)
      assertEquals(listed.statusCode(), 200, listed.body())
      assertEquals(ujson.read(listed.body())("parts").arr.length, 1)
      val early = complete(server, ada, id, messageId)
      assertEquals(early.statusCode(), 409, early.body())
      assertEquals(count(server, "SELECT COUNT(*) FROM message_files"), 0L)
      assertEquals(putPart(server, ada, id, 2, Array(bytes.last)).statusCode(), 204)
      val finished = complete(server, ada, id, messageId)
      assertEquals(finished.statusCode(), 200, finished.body())
      assert(download(server, ada.cookie, id).sameElements(bytes))

  test("html bytes are deleted and not attached"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "see this")
      val messageId = ujson.read(posted.body())("id").str
      val html = "<html></html>".getBytes(StandardCharsets.UTF_8)
      val id = sessionId(create(server, ada, roomId, "note.bin", html.length.toLong, "application/octet-stream"))
      assertEquals(putPart(server, ada, id, 1, html).statusCode(), 204)
      val finished = complete(server, ada, id, messageId)
      assertEquals(finished.statusCode(), 415, finished.body())
      assertEquals(count(server, "SELECT COUNT(*) FROM message_files"), 0L)
      assertEquals(count(server, "SELECT COUNT(*) FROM uploads"), 0L)
      assert(!Files.exists(server.database.getParent.resolve("files").resolve(id)))

  test("a declared html type is replaced by the sniffed image type"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "see this")
      val messageId = ujson.read(posted.body())("id").str
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "text/html"))
      assertEquals(putPart(server, ada, id, 1, PngBytes).statusCode(), 204)
      val finished = complete(server, ada, id, messageId)
      assertEquals(finished.statusCode(), 200, finished.body())
      assertEquals(ujson.read(finished.body())("mediaType").str, "image/png")

  test("an open session counts toward the account quota"):
    val config = AppConfig.local(TestKit.tempDatabase()).copy(accountQuotaBytes = 100L)
    TestKit.withServer(config): server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      assertEquals(create(server, ada, roomId, "a.bin", 80L, "application/octet-stream").statusCode(), 200)
      val second = create(server, ada, roomId, "b.bin", 80L, "application/octet-stream")
      assertEquals(second.statusCode(), 413, second.body())
      assertEquals(ujson.read(second.body())("error").str, "quota")

  test("the daily byte budget refuses a second session"):
    val config = AppConfig.local(TestKit.tempDatabase()).copy(uploadBudgetBytes = 100L)
    TestKit.withServer(config): server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      assertEquals(create(server, ada, roomId, "a.bin", 80L, "application/octet-stream").statusCode(), 200)
      val second = create(server, ada, roomId, "b.bin", 80L, "application/octet-stream")
      assertEquals(second.statusCode(), 429, second.body())
      assertEquals(ujson.read(second.body())("error").str, "limited")

  test("a session idle for more than a day is aborted"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      server.execute(s"UPDATE uploads SET touched_at = 0 WHERE id = '$id'")
      assertEquals(create(server, ada, roomId, "next.png", 1L, "image/png").statusCode(), 200)
      val listed = server.get(s"/api/uploads/$id", ada.cookie)
      assertEquals(listed.statusCode(), 403, listed.body())
      val sessionDir = server.database.getParent.resolve("files").resolve("uploads").resolve(id)
      assert(!Files.exists(sessionDir))

  test("an eleventh file is refused and the session remains"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "see this")
      val messageId = ujson.read(posted.body())("id").str
      attachTen(server, ada.cookie, roomId, messageId)
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      assertEquals(putPart(server, ada, id, 1, PngBytes).statusCode(), 204)
      val finished = complete(server, ada, id, messageId)
      assertEquals(finished.statusCode(), 409, finished.body())
      assertEquals(count(server, s"SELECT COUNT(*) FROM message_files WHERE message_id = '$messageId'"), 10L)
      assertEquals(count(server, s"SELECT COUNT(*) FROM uploads WHERE id = '$id'"), 1L)

  test("completing onto another member's message is refused and the session remains"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val posted = server.postText(bea, roomId, "mine")
      val messageId = ujson.read(posted.body())("id").str
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      assertEquals(putPart(server, ada, id, 1, PngBytes).statusCode(), 204)
      val finished = complete(server, ada, id, messageId)
      assertEquals(finished.statusCode(), 403, finished.body())
      assertEquals(count(server, s"SELECT COUNT(*) FROM uploads WHERE id = '$id'"), 1L)

  test("a completed session downloads the bytes and records disk storage"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "see this")
      val messageId = ujson.read(posted.body())("id").str
      val id = sessionId(create(server, ada, roomId, "shot.png", PngBytes.length.toLong, "image/png"))
      val signed = sign(server, ada, id, "1")
      assertEquals(signed.statusCode(), 200, signed.body())
      val url = ujson.read(signed.body())("parts")(0)("url").str
      assertEquals(url, s"/api/uploads/$id/parts/1")
      assertEquals(putPart(server, ada, id, 1, PngBytes).statusCode(), 204)
      val finished = complete(server, ada, id, messageId)
      assertEquals(finished.statusCode(), 200, finished.body())
      assert(download(server, ada.cookie, id).sameElements(PngBytes))
      assertEquals(text(server, s"SELECT storage FROM message_files WHERE id = '$id'"), "disk")
      assertEquals(text(server, s"SELECT storage_key FROM message_files WHERE id = '$id'"), "")

  private def open(server: TestKit.Server, size: Long, name: String, media: String): HttpResponse[String] =
    val ada = server.register("ada")
    val roomId = server.groupRoom(ada, "Night Watch")
    create(server, ada, roomId, name, size, media)

  private def owner(server: TestKit.Server, opened: HttpResponse[String]): TestKit.Member =
    val ignored = opened
    TestKit.Member("", server.signIn("ada@example.com"))

  private def pair(server: TestKit.Server): (TestKit.Member, TestKit.Member, String) =
    val ada = server.register("ada")
    val bea = server.register("bea")
    (ada, bea, server.directRoom(ada, bea))

  private def create(
    server: TestKit.Server,
    member: TestKit.Member,
    roomId: String,
    name: String,
    size: Long,
    media: String,
  ): HttpResponse[String] =
    server.post("/api/uploads", sessionBody(roomId, name, size, media), member.cookie)

  private def sessionBody(roomId: String, name: String, size: Long, media: String): String =
    s"""{"roomId":"$roomId","name":"$name","byteSize":$size,"mediaType":"$media"}"""

  private def sessionId(opened: HttpResponse[String]): String =
    assertEquals(opened.statusCode(), 200, opened.body())
    ujson.read(opened.body())("id").str

  private def sign(server: TestKit.Server, member: TestKit.Member, id: String, numbers: String): HttpResponse[String] =
    server.post(s"/api/uploads/$id/parts", s"""{"numbers":[$numbers]}""", member.cookie)

  private def putPart(
    server: TestKit.Server,
    member: TestKit.Member,
    id: String,
    number: Int,
    bytes: Array[Byte],
  ): HttpResponse[String] =
    server.putBytes(s"/api/uploads/$id/parts/$number", bytes, "application/octet-stream", member.cookie)

  private def complete(
    server: TestKit.Server,
    member: TestKit.Member,
    id: String,
    messageId: String,
  ): HttpResponse[String] =
    server.post(s"/api/uploads/$id/complete", s"""{"messageId":"$messageId"}""", member.cookie)

  private def attachTen(server: TestKit.Server, cookie: String, roomId: String, messageId: String): Unit =
    attachMore(server, cookie, roomId, messageId, 10)

  private def attachMore(
    server: TestKit.Server,
    cookie: String,
    roomId: String,
    messageId: String,
    left: Int,
  ): Unit =
    if left == 0 then ()
    else
      val uploaded = legacy(server, cookie, roomId, messageId)
      assertEquals(uploaded.statusCode(), 200, uploaded.body())
      attachMore(server, cookie, roomId, messageId, left - 1)

  private def legacy(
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
      .header("origin", TestKit.AllowedOrigin)
      .POST(HttpRequest.BodyPublishers.ofByteArray(multipart))
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofString())

  private def multipart: Array[Byte] =
    val head = ("--" + Boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"shot.png\"\r\n" +
      "Content-Type: image/png\r\n\r\n").getBytes(StandardCharsets.UTF_8)
    val tail = ("\r\n--" + Boundary + "--\r\n").getBytes(StandardCharsets.UTF_8)
    head ++ PngBytes ++ tail

  private def download(server: TestKit.Server, cookie: String, fileId: String): Array[Byte] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .GET()
      .build()
    val fetched = TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())
    assertEquals(fetched.statusCode(), 200)
    fetched.body()

  private def count(server: TestKit.Server, sql: String): Long =
    query(server, sql, _.getLong(1))

  private def text(server: TestKit.Server, sql: String): String =
    query(server, sql, _.getString(1))

  private def query[A](server: TestKit.Server, sql: String, read: java.sql.ResultSet => A): A =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + server.database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try
        statement.execute("PRAGMA busy_timeout = 5000")
        val rows = statement.executeQuery(sql)
        try
          assert(rows.next())
          read(rows)
        finally rows.close()
      finally statement.close()
    finally connection.close()
