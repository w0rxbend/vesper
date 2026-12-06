package com.worxbend.vesper.file

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.SequenceInputStream
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.sql.Connection
import java.sql.DriverManager
import java.time.Duration
import java.util.Collections
import java.util.UUID

class FileTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(60)
  private val Boundary = "vesper-boundary"
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(180, "s")

  test("a png is stored and the other member can fetch it"):
    withServer: (port, database) =>
      val room = joinRoom(port)
      val messageId = postText(port, room.adaCookie, room.roomId, "see this")
      val uploaded = upload(port, room.adaCookie, room.roomId, messageId, "shot.png", "image/png", PngBytes)
      assertEquals(uploaded.statusCode(), 200)
      assert(contentType(uploaded).startsWith("application/json"))
      val stored = ujson.read(uploaded.body())
      val fileId = stored("id").str
      UUID.fromString(fileId)
      assertEquals(stored("originalName").str, "shot.png")
      assertEquals(stored("mediaType").str, "image/png")
      assertEquals(stored("byteSize").num.toLong, PngBytes.length.toLong)
      assertEquals(text(database, "SELECT original_name FROM message_files"), "shot.png")
      assertEquals(text(database, "SELECT media_type FROM message_files"), "image/png")
      assertEquals(scalar(database, "SELECT byte_size FROM message_files"), PngBytes.length.toLong)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM message_files"), 1L)
      val names = directoryNames(database)
      assertEquals(names, List(fileId))
      assert(Files.readAllBytes(filesDirectory(database).resolve(fileId)).sameElements(PngBytes))
      val page = listMessages(port, room.beaCookie, room.roomId)
      assertEquals(page.statusCode(), 200)
      val listed = ujson.read(page.body())("messages")(0)("files")(0)
      assertEquals(listed("id").str, fileId)
      assertEquals(listed("originalName").str, "shot.png")
      assertEquals(listed("mediaType").str, "image/png")
      assertEquals(listed("byteSize").num.toLong, PngBytes.length.toLong)
      val fetched = download(port, room.beaCookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(header(fetched, "content-type").startsWith("image/png"))
      assertEquals(header(fetched, "x-content-type-options"), "nosniff")
      assert(header(fetched, "content-disposition").contains("shot.png"))
      assert(!header(fetched, "content-disposition").contains("\r"))
      assert(!header(fetched, "content-disposition").contains("\n"))
      assert(fetched.body().sameElements(PngBytes))

  test("an html upload is 415 and absent from disk"):
    withServer: (port, database) =>
      val ada = member(port)
      val messageId = postText(port, ada.cookie, ada.roomId, "note")
      val html = "<!DOCTYPE html><html><script>alert(1)</script></html>".getBytes(StandardCharsets.UTF_8)
      val uploaded = upload(port, ada.cookie, ada.roomId, messageId, "page.html", "image/png", html)
      assertUnsupported(uploaded)
      assertEquals(errorMessage(uploaded), "That file type is not allowed.")
      assertAbsent(database)

  test("an svg upload is 415 and absent from disk"):
    withServer: (port, database) =>
      val ada = member(port)
      val messageId = postText(port, ada.cookie, ada.roomId, "note")
      val svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".getBytes(StandardCharsets.UTF_8)
      val uploaded = upload(port, ada.cookie, ada.roomId, messageId, "pic.svg", "image/png", svg)
      assertUnsupported(uploaded)
      assertAbsent(database)

  test("html bytes named as png are 415 and absent from disk"):
    withServer: (port, database) =>
      val ada = member(port)
      val messageId = postText(port, ada.cookie, ada.roomId, "note")
      val html = "<!DOCTYPE html><html><body>no</body></html>".getBytes(StandardCharsets.UTF_8)
      val uploaded = upload(port, ada.cookie, ada.roomId, messageId, "photo.png", "image/png", html)
      assertUnsupported(uploaded)
      assertAbsent(database)

  test("javascript bytes are 415 and absent from disk"):
    withServer: (port, database) =>
      val ada = member(port)
      val messageId = postText(port, ada.cookie, ada.roomId, "note")
      val script = "function owned() { return 1 }\n".getBytes(StandardCharsets.UTF_8)
      val uploaded = upload(port, ada.cookie, ada.roomId, messageId, "notes.txt", "text/plain", script)
      assertUnsupported(uploaded)
      assertAbsent(database)

  test("a file over 25 MB is 413 and absent from disk"):
    withServer: (port, database) =>
      val ada = member(port)
      val messageId = postText(port, ada.cookie, ada.roomId, "note")
      val uploaded = uploadStream(port, ada.cookie, ada.roomId, messageId, "big.bin", "application/octet-stream")
      assertEquals(uploaded.statusCode(), 413)
      assertEquals(errorCode(uploaded), "too_large")
      assert(contentType(uploaded).startsWith("application/json"))
      // Pekko can answer 413 as soon as the body passes the limit, while the route is
      // still deleting the staged part on the database pool.
      awaitNoFiles(database)
      assertAbsent(database)

  test("a failed insert leaves no published file"):
    withServer: (port, database) =>
      val ada = member(port)
      val missingMessage = UUID.randomUUID().toString
      val uploaded = upload(port, ada.cookie, ada.roomId, missingMessage, "shot.png", "image/png", PngBytes)
      assertDenied(uploaded)
      assertAbsent(database)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM message_files"), 0L)

  test("a non-member cannot fetch the file"):
    withServer: (port, database) =>
      val room = joinRoom(port)
      register(port, "cyo@example.com", "cyo", "Cyo")
      val outsider = signIn(port, "cyo@example.com")
      val messageId = postText(port, room.adaCookie, room.roomId, "secret-bytes")
      val uploaded = upload(port, room.adaCookie, room.roomId, messageId, "shot.png", "image/png", PngBytes)
      assertEquals(uploaded.statusCode(), 200)
      val fileId = ujson.read(uploaded.body())("id").str
      val refused = download(port, outsider, fileId)
      assertDenied(refused)
      assert(!refused.body().sameElements(PngBytes))
      assertEquals(directoryNames(database), List(fileId))

  test("a member cannot attach a file to another member's message"):
    withServer: (port, database) =>
      val room = joinRoom(port)
      val adaMessage = postText(port, room.adaCookie, room.roomId, "ada wrote this")
      val uploaded = upload(port, room.beaCookie, room.roomId, adaMessage, "note.png", "image/png", PngBytes)
      assertDenied(uploaded)
      assertAbsent(database)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM message_files"), 0L)

  test("the eleventh file on one message is refused with 409"):
    withServer: (port, database) =>
      val ada = member(port)
      val messageId = postText(port, ada.cookie, ada.roomId, "album")
      (1 to 10).foreach { n =>
        assertEquals(upload(port, ada.cookie, ada.roomId, messageId, s"shot$n.png", "image/png", PngBytes).statusCode(), 200)
      }
      val eleventh = upload(port, ada.cookie, ada.roomId, messageId, "shot11.png", "image/png", PngBytes)
      assertEquals(eleventh.statusCode(), 409)
      assertEquals(errorCode(eleventh), "conflict")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM message_files"), 10L)
      assertEquals(directoryNames(database).length, 10)

  test("staged uploads left by a crash are deleted at startup and published files are kept"):
    val database = Files.createTempDirectory("vesper").resolve("vesper.sqlite")
    val directory = filesDirectory(database)
    Files.createDirectories(directory)
    Files.write(directory.resolve(UUID.randomUUID().toString + ".part"), PngBytes)
    val published = UUID.randomUUID().toString
    Files.write(directory.resolve(published), PngBytes)
    val running = com.worxbend.vesper.App.listen(database, 0)
    try assertEquals(directoryNames(database), List(published))
    finally running.stop()

  private def withServer(check: (Int, Path) => Unit): Unit =
    val database = Files.createTempDirectory("vesper").resolve("vesper.sqlite")
    val running = com.worxbend.vesper.App.listen(database, 0)
    try check(running.port, database)
    finally running.stop()

  private def member(port: Int): MemberRoom =
    register(port, "ada@example.com", "ada", "Ada")
    val cookie = signIn(port, "ada@example.com")
    val roomId = createRoom(port, cookie, "Night Watch")
    new MemberRoom(cookie, roomId)

  private def joinRoom(port: Int): SharedRoom =
    val adaId = register(port, "ada@example.com", "ada", "Ada")
    val beaId = register(port, "bea@example.com", "bea", "Bea")
    val adaCookie = signIn(port, "ada@example.com")
    val beaCookie = signIn(port, "bea@example.com")
    acceptContact(port, adaCookie, beaCookie, beaId)
    val roomId = createRoom(port, adaCookie, "Night Watch")
    val invited = postJson(port, adaCookie, "/api/rooms/" + roomId + "/invites", s"""{"accountId":"$beaId"}""")
    assertEquals(invited.statusCode(), 200)
    val inviteId = ujson.read(invited.body())("id").str
    val accepted = postJson(port, beaCookie, "/api/invites/" + inviteId + "/accept", "")
    assertEquals(accepted.statusCode(), 200)
    new SharedRoom(adaCookie, beaCookie, roomId, adaId)

  private def acceptContact(port: Int, fromCookie: String, toCookie: String, toId: String): Unit =
    val requested = postJson(port, fromCookie, "/api/contact-requests", s"""{"accountId":"$toId"}""")
    assertEquals(requested.statusCode(), 200)
    val requestId = ujson.read(requested.body())("id").str
    val accepted = postJson(port, toCookie, "/api/contact-requests/" + requestId + "/accept", "")
    assertEquals(accepted.statusCode(), 200)

  private def postText(port: Int, session: String, roomId: String, body: String): String =
    val clientMessageId = UUID.randomUUID().toString
    val payload = ujson.write(ujson.Obj("body" -> body, "clientMessageId" -> clientMessageId))
    val response = postJson(port, session, "/api/rooms/" + roomId + "/messages", payload)
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def upload(
    port: Int,
    session: String,
    roomId: String,
    messageId: String,
    fileName: String,
    partType: String,
    content: Array[Byte],
  ): HttpResponse[String] =
    val body = multipart(fileName, partType, content)
    val request = HttpRequest
      .newBuilder(fileUri(port, roomId, messageId))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .header("content-type", "multipart/form-data; boundary=" + Boundary)
      .POST(HttpRequest.BodyPublishers.ofByteArray(body))
      .build()
    sendText(request)

  private def uploadStream(
    port: Int,
    session: String,
    roomId: String,
    messageId: String,
    fileName: String,
    partType: String,
  ): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(fileUri(port, roomId, messageId))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .header("content-type", "multipart/form-data; boundary=" + Boundary)
      .POST(HttpRequest.BodyPublishers.ofInputStream(() => oversized(fileName, partType)))
      .build()
    sendText(request)

  private def oversized(fileName: String, partType: String): InputStream =
    val head = partHead(fileName, partType)
    val tail = partTail()
    val streams = java.util.List.of(
      new ByteArrayInputStream(head),
      new ZeroStream(MaxFileBytes + 1),
      new ByteArrayInputStream(tail),
    )
    new SequenceInputStream(Collections.enumeration(streams))

  private def multipart(fileName: String, partType: String, content: Array[Byte]): Array[Byte] =
    partHead(fileName, partType) ++ content ++ partTail()

  private def partHead(fileName: String, partType: String): Array[Byte] =
    ("--" + Boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"" + fileName + "\"\r\n" +
      "Content-Type: " + partType + "\r\n\r\n").getBytes(StandardCharsets.UTF_8)

  private def partTail(): Array[Byte] =
    ("\r\n--" + Boundary + "--\r\n").getBytes(StandardCharsets.UTF_8)

  private def fileUri(port: Int, roomId: String, messageId: String): URI =
    URI.create(s"http://127.0.0.1:$port/api/rooms/$roomId/messages/$messageId/files")

  private def download(port: Int, session: String, fileId: String): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/files/$fileId"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .GET()
      .build()
    sendBytes(request)

  private def listMessages(port: Int, session: String, roomId: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/rooms/$roomId/messages"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .GET()
      .build()
    sendText(request)

  private def register(port: Int, email: String, handle: String, displayName: String): String =
    val response = postJson(port, "", "/api/accounts", registerJson(email, handle, displayName))
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def registerJson(email: String, handle: String, displayName: String): String =
    s"""{"email":"$email","password":"password12","handle":"$handle","displayName":"$displayName"}"""

  private def signIn(port: Int, email: String): String =
    val response = postJson(port, "", "/api/session", s"""{"email":"$email","password":"password12"}""")
    assertEquals(response.statusCode(), 200)
    val headerValue = response.headers().allValues("set-cookie").get(0)
    headerValue.substring("vesper_session=".length).takeWhile(_ != ';')

  private def createRoom(port: Int, session: String, name: String): String =
    val response = postJson(port, session, "/api/rooms", s"""{"name":"$name"}""")
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def postJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
    val withCookie =
      if session.isEmpty then builder
      else builder.header("cookie", "vesper_session=" + session)
    sendText(withCookie.POST(HttpRequest.BodyPublishers.ofString(body)).build())

  private def sendText(request: HttpRequest): HttpResponse[String] =
    httpClient.send(request, HttpResponse.BodyHandlers.ofString())

  private def sendBytes(request: HttpRequest): HttpResponse[Array[Byte]] =
    httpClient.send(request, HttpResponse.BodyHandlers.ofByteArray())

  private def httpClient: HttpClient =
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()

  private def assertUnsupported(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 415)
    assertEquals(errorCode(response), "unsupported_type")

  private def assertDenied(response: HttpResponse[?]): Unit =
    assertEquals(response.statusCode(), 403)
    assertEquals(errorCode(response), "denied")
    assertEquals(errorMessage(response), "Not allowed.")

  private def errorCode(response: HttpResponse[?]): String =
    ujson.read(bodyText(response))("error").str

  private def errorMessage(response: HttpResponse[?]): String =
    ujson.read(bodyText(response))("message").str

  private def bodyText(response: HttpResponse[?]): String =
    response.body() match
      case text: String => text
      case bytes: Array[Byte] => new String(bytes, StandardCharsets.UTF_8)
      case other => other.toString

  private def contentType(response: HttpResponse[?]): String =
    header(response, "content-type")

  private def header(response: HttpResponse[?], name: String): String =
    response.headers().firstValue(name).orElse("")

  private def awaitNoFiles(database: Path): Unit =
    val deadline = System.nanoTime() + RequestWait.toNanos
    while directoryNames(database).nonEmpty && System.nanoTime() < deadline do Thread.sleep(20)

  private def assertAbsent(database: Path): Unit =
    assertEquals(directoryNames(database), Nil)
    assertEquals(scalar(database, "SELECT COUNT(*) FROM message_files"), 0L)

  private def directoryNames(database: Path): List[String] =
    val directory = filesDirectory(database)
    if !Files.exists(directory) then Nil
    else
      val listing = Files.list(directory)
      try
        val found = scala.collection.mutable.ListBuffer.empty[String]
        val iterator = listing.iterator
        while iterator.hasNext do found += iterator.next().getFileName.toString
        found.toList.sorted
      finally listing.close()

  private def filesDirectory(database: Path): Path =
    database.getParent.resolve("files")

  private def scalar(database: Path, sql: String): Long =
    query(database, sql, _.getLong(1))

  private def text(database: Path, sql: String): String =
    query(database, sql, _.getString(1))

  private def query[A](database: Path, sql: String, read: java.sql.ResultSet => A): A =
    withConnection(database) { connection =>
      val statement = connection.createStatement()
      try
        val rows = statement.executeQuery(sql)
        try
          assert(rows.next())
          read(rows)
        finally rows.close()
      finally statement.close()
    }

  private def withConnection[A](database: Path)(read: Connection => A): A =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val pragma = connection.createStatement()
      try pragma.execute("PRAGMA busy_timeout = 5000")
      finally pragma.close()
      read(connection)
    finally connection.close()

  private val MaxFileBytes: Long = 25L * 1024L * 1024L

  private final class MemberRoom(val cookie: String, val roomId: String)
  private final class SharedRoom(val adaCookie: String, val beaCookie: String, val roomId: String, val adaId: String)

  private final class ZeroStream(total: Long) extends InputStream:
    private var remaining: Long = total

    override def read(): Int =
      if remaining <= 0 then -1
      else
        remaining -= 1
        0

    override def read(buffer: Array[Byte], offset: Int, length: Int): Int =
      if remaining <= 0 then -1
      else
        val count = math.min(length.toLong, remaining).toInt
        java.util.Arrays.fill(buffer, offset, offset + count, 0.toByte)
        remaining -= count
        count
