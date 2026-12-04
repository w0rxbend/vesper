package com.worxbend.vesper.room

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

class DirectRoomTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(30)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("the first open inserts one direct room and both memberships"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val opened = postJson(port, adaCookie, "/api/rooms/direct", s"""{"accountId":"$bea"}""")
      assertEquals(opened.statusCode(), 200)
      val body = ujson.read(opened.body())
      val roomId = body("id").str
      UUID.fromString(roomId)
      assertEquals(body("name").str, "Bea")
      assertEquals(body("creatorId").str, ada)
      assertEquals(body("direct").bool, true)
      assertEquals(body("callMode").str, "idle")
      assertEquals(memberIds(body), Set(ada, bea))
      assert(!body.obj.contains("email"))
      assert(!opened.body().contains("ada@example.com"))
      assert(!opened.body().contains("bea@example.com"))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 2L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 0L)
      assertEquals(text(database, "SELECT creator_id FROM rooms"), ada)
      assertEquals(text(database, "SELECT name FROM rooms"), "")
      assertEquals(scalar(database, "SELECT direct FROM rooms"), 1L)
      assertEquals(text(database, "SELECT call_mode FROM rooms"), "idle")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships WHERE account_id = '" + ada + "'"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships WHERE account_id = '" + bea + "'"), 1L)

  test("a later open by either contact returns the same idle room"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val first = openDirect(port, adaCookie, bea)
      assertEquals(first.statusCode(), 200)
      val firstBody = ujson.read(first.body())
      val roomId = firstBody("id").str
      val again = openDirect(port, adaCookie, bea)
      assertEquals(again.statusCode(), 200)
      assertEquals(ujson.read(again.body()), firstBody)
      val byBea = openDirect(port, beaCookie, ada)
      assertEquals(byBea.statusCode(), 200)
      val beaBody = ujson.read(byBea.body())
      assertEquals(beaBody("id").str, roomId)
      assertEquals(beaBody("name").str, "Ada")
      assertEquals(beaBody("creatorId").str, ada)
      assertEquals(beaBody("direct").bool, true)
      assertEquals(beaBody("callMode").str, "idle")
      assertEquals(memberIds(beaBody), Set(ada, bea))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 2L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 0L)
      assertEquals(text(database, "SELECT call_mode FROM rooms"), "idle")

  test("removing the contact leaves both direct-room memberships"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val opened = openDirect(port, adaCookie, bea)
      assertEquals(opened.statusCode(), 200)
      val roomId = ujson.read(opened.body())("id").str
      val removed = deleteAt(port, adaCookie, "/api/contacts/" + bea)
      assertEquals(removed.statusCode(), 204)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contacts"), 0L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 2L)
      assertEquals(text(database, "SELECT call_mode FROM rooms"), "idle")
      val adaView = get(port, "/api/rooms/" + roomId, adaCookie)
      val beaView = get(port, "/api/rooms/" + roomId, beaCookie)
      assertEquals(adaView.statusCode(), 200)
      assertEquals(beaView.statusCode(), 200)
      assertEquals(ujson.read(adaView.body())("id").str, roomId)
      assertEquals(ujson.read(beaView.body())("id").str, roomId)
      assertEquals(ujson.read(adaView.body())("callMode").str, "idle")
      assertEquals(memberIds(ujson.read(adaView.body())), Set(ada, bea))
      assertEquals(memberIds(ujson.read(beaView.body())), Set(ada, bea))
      val refused = openDirect(port, adaCookie, bea)
      assertConflict(refused)
      assertEquals(errorMessage(refused), "Not a contact.")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 2L)

  test("restoring the contact returns the same direct room"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val opened = openDirect(port, adaCookie, bea)
      assertEquals(opened.statusCode(), 200)
      val roomId = ujson.read(opened.body())("id").str
      assertEquals(deleteAt(port, adaCookie, "/api/contacts/" + bea).statusCode(), 204)
      acceptContact(port, beaCookie, adaCookie, ada)
      val restored = openDirect(port, beaCookie, ada)
      assertEquals(restored.statusCode(), 200)
      val body = ujson.read(restored.body())
      assertEquals(body("id").str, roomId)
      assertEquals(body("creatorId").str, ada)
      assertEquals(body("name").str, "Ada")
      assertEquals(body("direct").bool, true)
      assertEquals(body("callMode").str, "idle")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 2L)
      assertEquals(text(database, "SELECT call_mode FROM rooms"), "idle")

  test("a one-sided request cannot open a direct room"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val requested = postJson(port, adaCookie, "/api/contact-requests", s"""{"accountId":"$bea"}""")
      assertEquals(requested.statusCode(), 200)
      val opened = openDirect(port, adaCookie, bea)
      assertConflict(opened)
      assertEquals(errorMessage(opened), "Not a contact.")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 0L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 0L)

  test("the creator cannot rename a direct room"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val opened = openDirect(port, adaCookie, bea)
      assertEquals(opened.statusCode(), 200)
      val roomId = ujson.read(opened.body())("id").str
      val renamed = patchJson(port, adaCookie, "/api/rooms/" + roomId, """{"name":"Taken"}""")
      assertDenied(renamed)
      assertEquals(text(database, "SELECT name FROM rooms"), "")
      val shown = get(port, "/api/rooms/" + roomId, adaCookie)
      assertEquals(shown.statusCode(), 200)
      assertEquals(ujson.read(shown.body())("name").str, "Bea")

  test("nobody can be invited into a direct room"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val cai = register(port, "cai@example.com", "cai", "Cai")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val caiCookie = signIn(port, "cai@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      acceptContact(port, adaCookie, caiCookie, cai)
      val roomId = ujson.read(openDirect(port, adaCookie, bea).body())("id").str
      val invited = postJson(port, adaCookie, "/api/rooms/" + roomId + "/invites", s"""{"accountId":"$cai"}""")
      assertDenied(invited)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 0L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships WHERE room_id = '" + roomId + "'"), 2L)
      assertEquals(get(port, "/api/rooms/" + roomId + "/messages", caiCookie).statusCode(), 403)

  test("an invite already stored for a direct room cannot be accepted"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val cai = register(port, "cai@example.com", "cai", "Cai")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val caiCookie = signIn(port, "cai@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = ujson.read(openDirect(port, adaCookie, bea).body())("id").str
      val inviteId = UUID.randomUUID().toString
      withConnection(database): connection =>
        val statement = connection.prepareStatement(
          "INSERT INTO invites(id, room_id, from_id, to_id, status) VALUES (?, ?, ?, ?, 'pending')"
        )
        try
          statement.setString(1, inviteId)
          statement.setString(2, roomId)
          statement.setString(3, ada)
          statement.setString(4, cai)
          statement.executeUpdate()
        finally statement.close()
      assertDenied(postJson(port, caiCookie, "/api/invites/" + inviteId + "/accept", ""))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships WHERE room_id = '" + roomId + "'"), 2L)

  private def memberIds(body: ujson.Value): Set[String] =
    body("members").arr.map(_("id").str).toSet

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

  private def acceptContact(port: Int, fromCookie: String, toCookie: String, toId: String): Unit =
    val requested = postJson(port, fromCookie, "/api/contact-requests", s"""{"accountId":"$toId"}""")
    assertEquals(requested.statusCode(), 200)
    val requestId = ujson.read(requested.body())("id").str
    val accepted = postJson(port, toCookie, "/api/contact-requests/" + requestId + "/accept", "")
    assertEquals(accepted.statusCode(), 200)

  private def openDirect(port: Int, session: String, accountId: String): HttpResponse[String] =
    postJson(port, session, "/api/rooms/direct", s"""{"accountId":"$accountId"}""")

  private def postJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    send(jsonBuilder(port, session, path).POST(HttpRequest.BodyPublishers.ofString(body)).build())

  private def patchJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    send(jsonBuilder(port, session, path).method("PATCH", HttpRequest.BodyPublishers.ofString(body)).build())

  private def get(port: Int, path: String, session: String): HttpResponse[String] =
    val builder = HttpRequest.newBuilder(URI.create(s"http://127.0.0.1:$port$path")).timeout(RequestWait)
    val request = builder.header("cookie", "vesper_session=" + session).GET().build()
    send(request)

  private def deleteAt(port: Int, session: String, path: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .DELETE()
      .build()
    send(request)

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

  private def jsonBuilder(port: Int, session: String, path: String): HttpRequest.Builder =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
    if session.isEmpty then builder
    else builder.header("cookie", "vesper_session=" + session)

  private def send(request: HttpRequest): HttpResponse[String] =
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
