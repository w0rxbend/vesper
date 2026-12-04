package com.worxbend.vesper.message

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.sql.Connection
import java.sql.DriverManager
import java.time.Duration
import java.util.UUID

class MessageTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(30)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a member still reads messages after a new session"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val firstCookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, firstCookie, "Night Watch")
      val clientMessageId = UUID.randomUUID().toString
      val posted = postMessage(port, firstCookie, roomId, "**hello**", clientMessageId)
      assertEquals(posted.statusCode(), 200)
      val messageId = ujson.read(posted.body())("id").str
      UUID.fromString(messageId)
      assertEquals(deleteSession(port, firstCookie).statusCode(), 204)
      val secondCookie = signIn(port, "ada@example.com")
      val page = listMessages(port, secondCookie, roomId, None)
      assertEquals(page.statusCode(), 200)
      val messages = ujson.read(page.body())("messages").arr
      assertEquals(messages.length, 1)
      assertEquals(messages(0)("id").str, messageId)
      assertEquals(messages(0)("roomId").str, roomId)
      assertEquals(messages(0)("authorId").str, ada)
      assertEquals(messages(0)("body").str, "**hello**")
      assertEquals(messages(0)("clientMessageId").str, clientMessageId)
      assertEquals(messages(0)("kind").str, "text")
      assertEquals(messages(0).obj.contains("email"), false)
      val expired = listMessages(port, firstCookie, roomId, None)
      assertEquals(expired.statusCode(), 401)
      assertEquals(errorCode(expired), "unauthenticated")

  test("a page is 50 messages newest first"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val clientIds = postCount(port, cookie, roomId, 51)
      val page = listMessages(port, cookie, roomId, None)
      assertEquals(page.statusCode(), 200)
      val shown = ujson.read(page.body())("messages").arr.map(_("clientMessageId").str).toVector
      assertEquals(shown, clientIds.reverse.take(50))

  test("before is a message id"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val posted = (1 to 3).toVector.map(number => sendOne(port, cookie, roomId, "m" + number.toString))
      val oldest = posted(0)
      val middle = posted(1)
      val newest = posted(2)
      assertEquals(messageIds(port, cookie, roomId, Some(newest.id)), Vector(middle.id, oldest.id))
      assertEquals(messageIds(port, cookie, roomId, Some(middle.id)), Vector(oldest.id))
      assertEquals(messageIds(port, cookie, roomId, Some(oldest.id)), Vector.empty)
      assertInvalid(listMessages(port, cookie, roomId, Some(newest.clientMessageId)))

  test("an unknown before id is invalid"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      assertEquals(sendOne(port, cookie, roomId, "kept").body, "kept")
      val response = listMessages(port, cookie, roomId, Some(UUID.randomUUID().toString))
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 1L)

  test("the same client message id and body returns the stored row"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val clientMessageId = UUID.randomUUID().toString
      val first = postMessage(port, cookie, roomId, "same body", clientMessageId)
      assertEquals(first.statusCode(), 200)
      val second = postMessage(port, cookie, roomId, "same body", clientMessageId)
      assertEquals(second.statusCode(), 200)
      assertEquals(ujson.read(second.body()), ujson.read(first.body()))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 1L)

  test("a different body for the same client message id is conflict"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val clientMessageId = UUID.randomUUID().toString
      val first = postMessage(port, cookie, roomId, "first body", clientMessageId)
      assertEquals(first.statusCode(), 200)
      val second = postMessage(port, cookie, roomId, "other body", clientMessageId)
      assertConflict(second)
      assertEquals(errorMessage(second), "Message id was reused with a different body.")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 1L)
      assertEquals(text(database, "SELECT body FROM messages"), "first body")

  test("a non-member and a missing room cannot read the log"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val posted = sendOne(port, adaCookie, roomId, "secret-markdown")
      val nonMember = listMessages(port, beaCookie, roomId, None)
      val missing = listMessages(port, adaCookie, UUID.randomUUID().toString, None)
      assertDenied(nonMember)
      assertDenied(missing)
      assertEquals(nonMember.body(), missing.body())
      assert(!nonMember.body().contains("secret-markdown"))
      assert(!nonMember.body().contains(posted.id))

  test("a non-member and a missing room cannot write the log"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val outsider = postMessage(port, beaCookie, roomId, "nope", UUID.randomUUID().toString)
      val missing = postMessage(port, adaCookie, UUID.randomUUID().toString, "nope", UUID.randomUUID().toString)
      assertDenied(outsider)
      assertDenied(missing)
      assertEquals(outsider.body(), missing.body())
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 0L)

  test("markdown source is stored"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val source = "**bold** and <script>alert(1)</script>"
      val posted = postMessage(port, cookie, roomId, source, UUID.randomUUID().toString)
      assertEquals(posted.statusCode(), 200)
      assert(contentType(posted).startsWith("application/json"))
      assertEquals(ujson.read(posted.body())("body").str, source)
      assertEquals(ujson.read(posted.body())("kind").str, "text")
      assert(!posted.body().contains("<strong>"))
      assertEquals(text(database, "SELECT body FROM messages"), source)

  test("a body of 8000 characters is stored and one more character is invalid"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      assertEquals(postMessage(port, cookie, roomId, "x" * 8000, UUID.randomUUID().toString).statusCode(), 200)
      assertEquals(postMessage(port, cookie, roomId, "x" * 8001, UUID.randomUUID().toString).statusCode(), 400)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 1L)

  test("posting past the burst of 60 messages is limited"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      // The bucket refills one post per second while the test runs, so allow a few extra.
      val statuses = (1 to 75).toVector.map(_ => postMessage(port, cookie, roomId, "line", UUID.randomUUID().toString))
      assert(statuses.take(60).forall(_.statusCode() == 200))
      val limited = statuses.find(_.statusCode() == 429)
      assert(limited.isDefined, "no post was limited")
      assertEquals(limited.map(response => ujson.read(response.body())("error").str), Some("limited"))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), statuses.count(_.statusCode() == 200).toLong)

  test("an empty room log is an empty page"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val page = listMessages(port, cookie, roomId, None)
      assertEquals(page.statusCode(), 200)
      assertEquals(ujson.read(page.body()), ujson.read("""{"messages":[]}"""))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 0L)

  test("messages without a session are unauthenticated"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val read = listMessages(port, "", roomId, None)
      val write = postMessage(port, "", roomId, "hello", UUID.randomUUID().toString)
      assertEquals(read.statusCode(), 401)
      assertEquals(errorCode(read), "unauthenticated")
      assertEquals(write.statusCode(), 401)
      assertEquals(errorCode(write), "unauthenticated")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 0L)

  test("an empty message body is invalid"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val response = postMessage(port, cookie, roomId, "", UUID.randomUUID().toString)
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages"), 0L)

  test("a one character body is stored"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val posted = postMessage(port, cookie, roomId, "x", UUID.randomUUID().toString)
      assertEquals(posted.statusCode(), 200)
      assertEquals(ujson.read(posted.body())("body").str, "x")
      assertEquals(text(database, "SELECT body FROM messages"), "x")

  private def withServer(check: (Int, Path) => Unit): Unit =
    val database = Files.createTempDirectory("vesper").resolve("vesper.sqlite")
    val running = com.worxbend.vesper.App.listen(database, 0)
    try check(running.port, database)
    finally running.stop()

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

  private def postCount(port: Int, session: String, roomId: String, count: Int): Vector[String] =
    (1 to count).toVector.map { _ =>
      sendOne(port, session, roomId, "line").clientMessageId
    }

  private def sendOne(port: Int, session: String, roomId: String, body: String): StoredMessage =
    val clientMessageId = UUID.randomUUID().toString
    val response = postMessage(port, session, roomId, body, clientMessageId)
    assertEquals(response.statusCode(), 200)
    val parsed = ujson.read(response.body())
    new StoredMessage(parsed("id").str, clientMessageId, parsed("body").str)

  private def messageIds(port: Int, session: String, roomId: String, before: Option[String]): Vector[String] =
    val response = listMessages(port, session, roomId, before)
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("messages").arr.map(_("id").str).toVector

  private def postMessage(
    port: Int,
    session: String,
    roomId: String,
    body: String,
    clientMessageId: String,
  ): HttpResponse[String] =
    val payload = ujson.write(ujson.Obj("body" -> body, "clientMessageId" -> clientMessageId))
    postJson(port, session, "/api/rooms/" + roomId + "/messages", payload)

  private def listMessages(
    port: Int,
    session: String,
    roomId: String,
    before: Option[String],
  ): HttpResponse[String] =
    val path = before match
      case None => "/api/rooms/" + roomId + "/messages"
      case Some(messageId) => "/api/rooms/" + roomId + "/messages?before=" + messageId
    get(port, path, session)

  private def deleteSession(port: Int, session: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/session"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .DELETE()
      .build()
    send(request)

  private def assertInvalid(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 400)
    assertEquals(errorCode(response), "invalid")

  private def assertDenied(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 403)
    assertEquals(errorCode(response), "denied")

  private def assertConflict(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 409)
    assertEquals(errorCode(response), "conflict")

  private def errorCode(response: HttpResponse[String]): String =
    ujson.read(response.body())("error").str

  private def errorMessage(response: HttpResponse[String]): String =
    ujson.read(response.body())("message").str

  private def contentType(response: HttpResponse[String]): String =
    response.headers().firstValue("content-type").orElse("")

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
    // JDK HttpClient defaults to HTTP/2 and drops a cleartext 2xx if the server closes early.
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build().send(
      request,
      HttpResponse.BodyHandlers.ofString(),
    )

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

  private final class StoredMessage(val id: String, val clientMessageId: String, val body: String)
