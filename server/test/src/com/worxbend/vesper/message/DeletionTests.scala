package com.worxbend.vesper.message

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
import java.util.UUID

class DeletionTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(60)
  private val Boundary = "vesper-boundary"
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(180, "s")

  test("either direct-room member deletes a message and its file"):
    withServer: (port, database) =>
      val room = openDirect(port)
      val kept = postText(port, room.adaCookie, room.roomId, "keep-this")
      val dropped = postText(port, room.adaCookie, room.roomId, "drop-this")
      val fileId = storePng(port, room.adaCookie, room.roomId, dropped, database)
      val deleted = deleteAt(port, room.beaCookie, "/api/messages/" + dropped)
      assertEquals(deleted.statusCode(), 204)
      assertEquals(count(database, "messages"), 1L)
      assertEquals(countWhere(database, "messages", kept), 1L)
      assertEquals(countWhere(database, "messages", dropped), 0L)
      assertEquals(count(database, "message_files"), 0L)
      assert(!Files.exists(filesDirectory(database).resolve(fileId)))
      val page = listed(port, room.adaCookie, room.roomId)
      assertEquals(page.length, 1)
      assertEquals(page(0)("id").str, kept)
      assertEquals(page(0)("body").str, "keep-this")
      val fetched = download(port, room.beaCookie, fileId)
      assertDenied(fetched)
      assert(!fetched.body().sameElements(PngBytes))

  test("a group-room author cannot delete their own message"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "bea wrote this")
      val fileId = storePng(port, room.beaCookie, room.roomId, messageId, database)
      val deleted = deleteAt(port, room.beaCookie, "/api/messages/" + messageId)
      assertDenied(deleted)
      assertEquals(errorMessage(deleted), "Not allowed.")
      assertEquals(count(database, "messages"), 1L)
      assertEquals(text(database, "SELECT body FROM messages"), "bea wrote this")
      assertEquals(count(database, "message_files"), 1L)
      assert(Files.readAllBytes(filesDirectory(database).resolve(fileId)).sameElements(PngBytes))
      val page = listed(port, room.beaCookie, room.roomId)
      assertEquals(page.length, 1)
      assertEquals(page(0)("id").str, messageId)

  test("a group-room creator deletes a message that has a deletion request"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "please remove")
      val fileId = storePng(port, room.beaCookie, room.roomId, messageId, database)
      val requested = postAt(port, room.beaCookie, "/api/messages/" + messageId + "/deletion-request")
      assertEquals(requested.statusCode(), 200)
      val deleted = deleteAt(port, room.adaCookie, "/api/messages/" + messageId)
      assertEquals(deleted.statusCode(), 204)
      assertEquals(count(database, "messages"), 0L)
      assertEquals(count(database, "message_files"), 0L)
      assertEquals(count(database, "deletion_requests"), 0L)
      assert(!Files.exists(filesDirectory(database).resolve(fileId)))
      assertEquals(listed(port, room.beaCookie, room.roomId).length, 0)

  test("a non-member and a missing message are both denied"):
    withServer: (port, database) =>
      val room = openPair(port)
      register(port, "cyo@example.com", "cyo", "Cyo")
      val outsider = signIn(port, "cyo@example.com")
      val messageId = postText(port, room.adaCookie, room.roomId, "secret-log")
      val missingId = UUID.randomUUID().toString
      val outsiderDelete = deleteAt(port, outsider, "/api/messages/" + messageId)
      val missingDelete = deleteAt(port, room.adaCookie, "/api/messages/" + missingId)
      val outsiderRequest = postAt(port, outsider, "/api/messages/" + messageId + "/deletion-request")
      assertDenied(outsiderDelete)
      assertDenied(missingDelete)
      assertEquals(outsiderDelete.body(), missingDelete.body())
      assertDenied(outsiderRequest)
      assert(!outsiderDelete.body().contains("secret-log"))
      assert(!outsiderRequest.body().contains(messageId))
      assertEquals(count(database, "messages"), 1L)
      assertEquals(count(database, "deletion_requests"), 0L)

  test("the same requester gets the same deletion request"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "ask to remove")
      val first = postAt(port, room.beaCookie, "/api/messages/" + messageId + "/deletion-request")
      assertEquals(first.statusCode(), 200)
      val filed = ujson.read(first.body())
      val requestId = filed("id").str
      UUID.fromString(requestId)
      assertEquals(filed("messageId").str, messageId)
      assertEquals(filed("requesterId").str, room.beaId)
      assertEquals(filed("status").str, "pending")
      assert(!first.body().contains("@"))
      val again = postAt(port, room.beaCookie, "/api/messages/" + messageId + "/deletion-request")
      assertEquals(again.statusCode(), 200)
      assertEquals(ujson.read(again.body())("id").str, requestId)
      assertEquals(count(database, "deletion_requests"), 1L)
      assertEquals(text(database, "SELECT status FROM deletion_requests"), "pending")
      assertVisible(listed(port, room.beaCookie, room.roomId)(0), requestId, room.beaId)
      assertVisible(listed(port, room.adaCookie, room.roomId)(0), requestId, room.beaId)
      assertEquals(count(database, "messages"), 1L)

  test("a second member does not create a second deletion request"):
    withServer: (port, database) =>
      val room = openTrio(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "one request")
      val filed = ujson.read(postAt(port, room.beaCookie, "/api/messages/" + messageId + "/deletion-request").body())
      val requestId = filed("id").str
      val second = postAt(port, room.cyoCookie, "/api/messages/" + messageId + "/deletion-request")
      assertConflict(second)
      assertEquals(errorMessage(second), "A deletion request is already open.")
      assert(!second.body().contains(requestId))
      assert(!second.body().contains(room.beaId))
      assertEquals(count(database, "deletion_requests"), 1L)
      assertEquals(text(database, "SELECT requester_id FROM deletion_requests"), room.beaId)
      val hidden = listed(port, room.cyoCookie, room.roomId)(0)
      assertEquals(hidden("id").str, messageId)
      assert(!hidden.obj.contains("deletionRequest"))
      assertEquals(count(database, "messages"), 1L)

  test("accepting a deletion request removes the message and the file"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "with a file")
      val fileId = storePng(port, room.beaCookie, room.roomId, messageId, database)
      val requestId = requestIdOf(port, room.beaCookie, messageId)
      val accepted = postAt(port, room.adaCookie, "/api/deletion-requests/" + requestId + "/accept")
      assertEquals(accepted.statusCode(), 200)
      val body = ujson.read(accepted.body())
      assertEquals(body("id").str, requestId)
      assertEquals(body("messageId").str, messageId)
      assertEquals(body("requesterId").str, room.beaId)
      assertEquals(body("status").str, "accepted")
      assertEquals(count(database, "messages"), 0L)
      assertEquals(count(database, "message_files"), 0L)
      assertEquals(count(database, "deletion_requests"), 0L)
      assert(!Files.exists(filesDirectory(database).resolve(fileId)))
      assertEquals(listed(port, room.adaCookie, room.roomId).length, 0)
      val fetched = download(port, room.beaCookie, fileId)
      assertDenied(fetched)
      assert(!fetched.body().sameElements(PngBytes))

  test("declining a deletion request leaves the message"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "still here")
      val fileId = storePng(port, room.beaCookie, room.roomId, messageId, database)
      val requestId = requestIdOf(port, room.beaCookie, messageId)
      val declined = postAt(port, room.adaCookie, "/api/deletion-requests/" + requestId + "/decline")
      assertEquals(declined.statusCode(), 200)
      val body = ujson.read(declined.body())
      assertEquals(body("id").str, requestId)
      assertEquals(body("status").str, "declined")
      assertEquals(count(database, "messages"), 1L)
      assertEquals(text(database, "SELECT body FROM messages"), "still here")
      assertEquals(count(database, "message_files"), 1L)
      assertEquals(text(database, "SELECT status FROM deletion_requests"), "declined")
      assert(Files.readAllBytes(filesDirectory(database).resolve(fileId)).sameElements(PngBytes))
      assert(!listed(port, room.adaCookie, room.roomId)(0).obj.contains("deletionRequest"))
      assert(!listed(port, room.beaCookie, room.roomId)(0).obj.contains("deletionRequest"))

  test("cancelling a deletion request leaves the message"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.beaCookie, room.roomId, "still here")
      val fileId = storePng(port, room.beaCookie, room.roomId, messageId, database)
      val requestId = requestIdOf(port, room.beaCookie, messageId)
      val cancelled = deleteAt(port, room.beaCookie, "/api/deletion-requests/" + requestId)
      assertEquals(cancelled.statusCode(), 204)
      assertEquals(count(database, "messages"), 1L)
      assertEquals(text(database, "SELECT body FROM messages"), "still here")
      assertEquals(count(database, "message_files"), 1L)
      assertEquals(text(database, "SELECT status FROM deletion_requests"), "cancelled")
      assert(Files.readAllBytes(filesDirectory(database).resolve(fileId)).sameElements(PngBytes))
      assert(!listed(port, room.adaCookie, room.roomId)(0).obj.contains("deletionRequest"))
      assert(!listed(port, room.beaCookie, room.roomId)(0).obj.contains("deletionRequest"))

  test("deletion without a session is unauthenticated"):
    withServer: (port, database) =>
      val room = openPair(port)
      val messageId = postText(port, room.adaCookie, room.roomId, "kept")
      val deleted = deleteAt(port, "", "/api/messages/" + messageId)
      val requested = postAt(port, "", "/api/messages/" + messageId + "/deletion-request")
      assertEquals(deleted.statusCode(), 401)
      assertEquals(errorCode(deleted), "unauthenticated")
      assertEquals(requested.statusCode(), 401)
      assertEquals(errorCode(requested), "unauthenticated")
      assertEquals(count(database, "messages"), 1L)
      assertEquals(count(database, "deletion_requests"), 0L)

  private def withServer(check: (Int, Path) => Unit): Unit =
    val database = Files.createTempDirectory("vesper").resolve("vesper.sqlite")
    val running = com.worxbend.vesper.App.listen(database, 0)
    try check(running.port, database)
    finally running.stop()

  private def openDirect(port: Int): DirectPair =
    register(port, "ada@example.com", "ada", "Ada")
    val beaId = register(port, "bea@example.com", "bea", "Bea")
    val adaCookie = signIn(port, "ada@example.com")
    val beaCookie = signIn(port, "bea@example.com")
    acceptContact(port, adaCookie, beaCookie, beaId)
    val opened = postJson(port, adaCookie, "/api/rooms/direct", s"""{"accountId":"$beaId"}""")
    assertEquals(opened.statusCode(), 200)
    new DirectPair(adaCookie, beaCookie, ujson.read(opened.body())("id").str)

  private def openPair(port: Int): PairRoom =
    val adaId = register(port, "ada@example.com", "ada", "Ada")
    val beaId = register(port, "bea@example.com", "bea", "Bea")
    val adaCookie = signIn(port, "ada@example.com")
    val beaCookie = signIn(port, "bea@example.com")
    acceptContact(port, adaCookie, beaCookie, beaId)
    val roomId = createRoom(port, adaCookie, "Night Watch")
    invite(port, adaCookie, beaCookie, roomId, beaId)
    new PairRoom(adaId, beaId, adaCookie, beaCookie, roomId)

  private def openTrio(port: Int): TrioRoom =
    val pair = openPair(port)
    val cyoId = register(port, "cyo@example.com", "cyo", "Cyo")
    val cyoCookie = signIn(port, "cyo@example.com")
    acceptContact(port, pair.adaCookie, cyoCookie, cyoId)
    invite(port, pair.adaCookie, cyoCookie, pair.roomId, cyoId)
    new TrioRoom(pair.adaId, pair.beaId, cyoId, pair.adaCookie, pair.beaCookie, cyoCookie, pair.roomId)

  private def acceptContact(port: Int, fromCookie: String, toCookie: String, toId: String): Unit =
    val requested = postJson(port, fromCookie, "/api/contact-requests", s"""{"accountId":"$toId"}""")
    assertEquals(requested.statusCode(), 200)
    val requestId = ujson.read(requested.body())("id").str
    val accepted = postJson(port, toCookie, "/api/contact-requests/" + requestId + "/accept", "")
    assertEquals(accepted.statusCode(), 200)

  private def invite(port: Int, fromCookie: String, toCookie: String, roomId: String, toId: String): Unit =
    val invited = postJson(port, fromCookie, "/api/rooms/" + roomId + "/invites", s"""{"accountId":"$toId"}""")
    assertEquals(invited.statusCode(), 200)
    val inviteId = ujson.read(invited.body())("id").str
    val accepted = postJson(port, toCookie, "/api/invites/" + inviteId + "/accept", "")
    assertEquals(accepted.statusCode(), 200)

  private def requestIdOf(port: Int, session: String, messageId: String): String =
    val response = postAt(port, session, "/api/messages/" + messageId + "/deletion-request")
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def storePng(port: Int, session: String, roomId: String, messageId: String, database: Path): String =
    val uploaded = upload(port, session, roomId, messageId, "shot.png", "image/png", PngBytes)
    assertEquals(uploaded.statusCode(), 200)
    val fileId = ujson.read(uploaded.body())("id").str
    assert(Files.readAllBytes(filesDirectory(database).resolve(fileId)).sameElements(PngBytes))
    fileId

  private def assertVisible(message: ujson.Value, requestId: String, requesterId: String): Unit =
    val mark = message("deletionRequest")
    assertEquals(mark.obj.size, 2)
    assertEquals(mark.obj.contains("id"), true)
    assertEquals(mark.obj.contains("requesterId"), true)
    assertEquals(mark("id").str, requestId)
    assertEquals(mark("requesterId").str, requesterId)

  private def register(port: Int, email: String, handle: String, displayName: String): String =
    val response = postJson(port, "", "/api/accounts", registerJson(email, handle, displayName))
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def registerJson(email: String, handle: String, displayName: String): String =
    s"""{"email":"$email","password":"password12","handle":"$handle","displayName":"$displayName"}"""

  private def signIn(port: Int, email: String): String =
    val response = postJson(port, "", "/api/session", s"""{"email":"$email","password":"password12"}""")
    assertEquals(response.statusCode(), 200)
    val header = response.headers().allValues("set-cookie").get(0)
    header.substring("vesper_session=".length).takeWhile(_ != ';')

  private def createRoom(port: Int, session: String, name: String): String =
    val response = postJson(port, session, "/api/rooms", s"""{"name":"$name"}""")
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def postText(port: Int, session: String, roomId: String, body: String): String =
    val clientMessageId = UUID.randomUUID().toString
    val payload = ujson.write(ujson.Obj("body" -> body, "clientMessageId" -> clientMessageId))
    val response = postJson(port, session, "/api/rooms/" + roomId + "/messages", payload)
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def listed(
    port: Int,
    session: String,
    roomId: String,
  ): scala.collection.mutable.ArrayBuffer[ujson.Value] =
    val response = listMessages(port, session, roomId)
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("messages").arr

  private def listMessages(port: Int, session: String, roomId: String): HttpResponse[String] =
    get(port, "/api/rooms/" + roomId + "/messages", session)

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
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/rooms/$roomId/messages/$messageId/files"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .header("content-type", "multipart/form-data; boundary=" + Boundary)
      .POST(HttpRequest.BodyPublishers.ofByteArray(body))
      .build()
    send(request)

  private def multipart(fileName: String, partType: String, content: Array[Byte]): Array[Byte] =
    partHead(fileName, partType) ++ content ++ partTail()

  private def partHead(fileName: String, partType: String): Array[Byte] =
    ("--" + Boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"" + fileName + "\"\r\n" +
      "Content-Type: " + partType + "\r\n\r\n").getBytes(StandardCharsets.UTF_8)

  private def partTail(): Array[Byte] =
    ("\r\n--" + Boundary + "--\r\n").getBytes(StandardCharsets.UTF_8)

  private def download(port: Int, session: String, fileId: String): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/files/$fileId"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .GET()
      .build()
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build().send(
      request,
      HttpResponse.BodyHandlers.ofByteArray(),
    )

  private def postAt(port: Int, session: String, path: String): HttpResponse[String] =
    postJson(port, session, path, "")

  private def deleteAt(port: Int, session: String, path: String): HttpResponse[String] =
    val builder = HttpRequest.newBuilder(URI.create(s"http://127.0.0.1:$port$path")).timeout(RequestWait)
    val request =
      if session.isEmpty then builder.DELETE().build()
      else builder.header("cookie", "vesper_session=" + session).DELETE().build()
    send(request)

  private def assertDenied(response: HttpResponse[?]): Unit =
    assertEquals(response.statusCode(), 403)
    assertEquals(errorCode(response), "denied")

  private def assertConflict(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 409)
    assertEquals(errorCode(response), "conflict")

  private def errorCode(response: HttpResponse[?]): String =
    ujson.read(bodyText(response))("error").str

  private def errorMessage(response: HttpResponse[?]): String =
    ujson.read(bodyText(response))("message").str

  private def bodyText(response: HttpResponse[?]): String =
    response.body() match
      case text: String => text
      case bytes: Array[Byte] => new String(bytes, StandardCharsets.UTF_8)
      case other => other.toString

  private def postJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    send(jsonRequest(port, session, path, body))

  private def jsonRequest(port: Int, session: String, path: String, body: String): HttpRequest =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
    val withCookie =
      if session.isEmpty then builder
      else builder.header("cookie", "vesper_session=" + session)
    withCookie.POST(HttpRequest.BodyPublishers.ofString(body)).build()

  private def get(port: Int, path: String, session: String): HttpResponse[String] =
    val builder = HttpRequest.newBuilder(URI.create(s"http://127.0.0.1:$port$path")).timeout(RequestWait)
    val request =
      if session.isEmpty then builder.GET().build()
      else builder.header("cookie", "vesper_session=" + session).GET().build()
    send(request)

  private def send(request: HttpRequest): HttpResponse[String] =
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build().send(
      request,
      HttpResponse.BodyHandlers.ofString(),
    )

  private def count(database: Path, table: String): Long =
    scalar(database, "SELECT COUNT(*) FROM " + table)

  private def countWhere(database: Path, table: String, id: String): Long =
    scalar(database, "SELECT COUNT(*) FROM " + table + " WHERE id = '" + id + "'")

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

  private def filesDirectory(database: Path): Path =
    database.getParent.resolve("files")

  private final class DirectPair(val adaCookie: String, val beaCookie: String, val roomId: String)
  private final class PairRoom(
    val adaId: String,
    val beaId: String,
    val adaCookie: String,
    val beaCookie: String,
    val roomId: String,
  )
  private final class TrioRoom(
    val adaId: String,
    val beaId: String,
    val cyoId: String,
    val adaCookie: String,
    val beaCookie: String,
    val cyoCookie: String,
    val roomId: String,
  )
