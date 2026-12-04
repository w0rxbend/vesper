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

class RoomTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(30)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a member can read the group room they created"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val created = postJson(port, cookie, "/api/rooms", """{"name":"Night Watch"}""")
      assertEquals(created.statusCode(), 200)
      val roomId = ujson.read(created.body())("id").str
      UUID.fromString(roomId)
      val shown = get(port, "/api/rooms/" + roomId, cookie)
      assertEquals(shown.statusCode(), 200)
      val body = ujson.read(shown.body())
      // The read adds the live call block; everything else matches the create answer.
      assertEquals(ujson.Obj.from(body.obj.filterNot(_._1 == "call")), ujson.read(created.body()))
      assertEquals(body("call")("mode").str, "idle")
      assertEquals(body("id").str, roomId)
      assertEquals(body("name").str, "Night Watch")
      assertEquals(body("creatorId").str, ada)
      assertEquals(body("direct").bool, false)
      assertEquals(body("callMode").str, "idle")
      val members = body("members").arr
      assertEquals(members.length, 1)
      assertEquals(members(0)("id").str, ada)
      assertEquals(members(0)("handle").str, "ada")
      assertEquals(members(0)("displayName").str, "Ada")
      assertEquals(members(0).obj.contains("email"), false)
      assert(!shown.body().contains("ada@example.com"))

  test("a non-member and a missing room are the same refusal"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val nonMember = get(port, "/api/rooms/" + roomId, beaCookie)
      val missing = get(port, "/api/rooms/" + UUID.randomUUID(), adaCookie)
      assertDenied(nonMember)
      assertDenied(missing)
      assertEquals(nonMember.body(), missing.body())
      assert(!nonMember.body().contains("Night Watch"))
      assert(!nonMember.body().contains(roomId))

  test("a non-member invite and a missing room are the same refusal"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val cam = register(port, "cam@example.com", "cam", "Cam")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val camCookie = signIn(port, "cam@example.com")
      acceptContact(port, adaCookie, camCookie, cam)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val missing = postInvite(port, adaCookie, UUID.randomUUID().toString, cam)
      val outsider = postInvite(port, beaCookie, roomId, cam)
      assertDenied(missing)
      assertDenied(outsider)
      assertEquals(missing.body(), outsider.body())
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 0L)

  test("an invite to a non-contact is refused"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val response = postInvite(port, adaCookie, roomId, bea)
      assertConflict(response)
      assertEquals(errorMessage(response), "Not a contact.")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 0L)

  test("an invite to oneself is refused"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Night Watch")
      val response = postInvite(port, cookie, roomId, ada)
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 0L)

  test("an invite to a member is refused"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val invited = postInvite(port, adaCookie, roomId, bea)
      assertEquals(invited.statusCode(), 200)
      val inviteId = ujson.read(invited.body())("id").str
      assertEquals(acceptInvite(port, beaCookie, inviteId).statusCode(), 200)
      val again = postInvite(port, adaCookie, roomId, bea)
      assertConflict(again)
      assertEquals(errorMessage(again), "Already a member.")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 1L)

  test("a second pending invite returns the same row"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val first = postInvite(port, adaCookie, roomId, bea)
      assertEquals(first.statusCode(), 200)
      val firstBody = ujson.read(first.body())
      assertEquals(firstBody("roomId").str, roomId)
      assertEquals(firstBody("fromId").str, ada)
      assertEquals(firstBody("toId").str, bea)
      assertEquals(firstBody("status").str, "pending")
      UUID.fromString(firstBody("id").str)
      val second = postInvite(port, adaCookie, roomId, bea)
      assertEquals(second.statusCode(), 200)
      assertEquals(ujson.read(second.body()), firstBody)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM invites"), 1L)

  test("revoking an invite keeps the contact out of the room"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val invited = postInvite(port, adaCookie, roomId, bea)
      assertEquals(invited.statusCode(), 200)
      val inviteId = ujson.read(invited.body())("id").str
      val revoked = revokeInvite(port, adaCookie, inviteId)
      assertEquals(revoked.statusCode(), 200)
      val body = ujson.read(revoked.body())
      assertEquals(body("id").str, inviteId)
      assertEquals(body("status").str, "revoked")
      val accepted = acceptInvite(port, beaCookie, inviteId)
      assertInvalid(accepted)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 1L)
      assertEquals(memberCount(database, bea), 0L)

  test("the eighth member is stored"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      (1 to 6).foreach(_ => insertMembership(database, roomId, UUID.randomUUID().toString))
      val invited = postInvite(port, adaCookie, roomId, bea)
      assertEquals(invited.statusCode(), 200)
      val accepted = acceptInvite(port, beaCookie, ujson.read(invited.body())("id").str)
      assertEquals(accepted.statusCode(), 200)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 8L)
      assertEquals(memberCount(database, bea), 1L)

  test("the ninth member is refused and not stored"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      (1 to 7).foreach(_ => insertMembership(database, roomId, UUID.randomUUID().toString))
      val invited = postInvite(port, adaCookie, roomId, bea)
      assertEquals(invited.statusCode(), 200)
      val accepted = acceptInvite(port, beaCookie, ujson.read(invited.body())("id").str)
      assertConflict(accepted)
      assertEquals(errorMessage(accepted), "Room is full.")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 8L)
      assertEquals(memberCount(database, bea), 0L)
      assertEquals(text(database, "SELECT status FROM invites"), "pending")

  test("the creator can rename the room"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "Old Name")
      val renamed = patchJson(port, cookie, "/api/rooms/" + roomId, """{"name":"New Name"}""")
      assertEquals(renamed.statusCode(), 200)
      assertEquals(ujson.read(renamed.body())("name").str, "New Name")
      assertEquals(ujson.read(renamed.body())("id").str, roomId)
      assertEquals(text(database, "SELECT name FROM rooms"), "New Name")

  test("another member cannot rename the room"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = createRoom(port, adaCookie, "Old Name")
      val invited = postInvite(port, adaCookie, roomId, bea)
      assertEquals(invited.statusCode(), 200)
      assertEquals(acceptInvite(port, beaCookie, ujson.read(invited.body())("id").str).statusCode(), 200)
      val renamed = patchJson(port, beaCookie, "/api/rooms/" + roomId, """{"name":"Taken"}""")
      assertDenied(renamed)
      assertEquals(text(database, "SELECT name FROM rooms"), "Old Name")

  test("the room list never shows a room the caller is not a member of"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val listed = get(port, "/api/rooms", beaCookie)
      assertEquals(listed.statusCode(), 200)
      assert(!listed.body().contains(roomId))
      assert(!listed.body().contains("Night Watch"))

  test("an empty room name is invalid"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val response = postJson(port, cookie, "/api/rooms", """{"name":""}""")
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 0L)

  test("a room name of one character is stored"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, cookie, "N")
      assertEquals(text(database, "SELECT name FROM rooms WHERE id = '" + roomId + "'"), "N")

  test("a room name of 60 characters is stored"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val name = "n" * 60
      val roomId = createRoom(port, cookie, name)
      assertEquals(text(database, "SELECT name FROM rooms WHERE id = '" + roomId + "'"), name)

  test("a room name of 61 characters is invalid"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val response = postJson(port, cookie, "/api/rooms", "{\"name\":\"" + ("n" * 61) + "\"}")
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 0L)

  test("listing invites without a session is unauthenticated"):
    withServer: (port, _) =>
      val response = get(port, "/api/invites", "")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  test("a signed-in account lists only their invites"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val cam = register(port, "cam@example.com", "cam", "Cam")
      register(port, "cyra@example.com", "cyra", "Cyra")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val camCookie = signIn(port, "cam@example.com")
      val cyraCookie = signIn(port, "cyra@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      acceptContact(port, adaCookie, camCookie, cam)
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val invited = postInvite(port, adaCookie, roomId, bea)
      assertEquals(invited.statusCode(), 200)
      val inviteId = ujson.read(invited.body())("id").str
      assertEquals(postInvite(port, adaCookie, roomId, cam).statusCode(), 200)
      val listed = get(port, "/api/invites", beaCookie)
      assertEquals(listed.statusCode(), 200)
      val rows = ujson.read(listed.body()).arr
      assertEquals(rows.length, 1)
      assertEquals(rows(0)("id").str, inviteId)
      assertEquals(rows(0)("roomId").str, roomId)
      assertEquals(rows(0)("fromId").str, ada)
      assertEquals(rows(0)("toId").str, bea)
      assertEquals(rows(0)("status").str, "pending")
      assertEquals(rows(0)("handle").str, "ada")
      assertEquals(rows(0)("displayName").str, "Ada")
      assertEquals(rows(0).obj.contains("email"), false)
      assert(!listed.body().contains("@"))
      val adaRows = ujson.read(get(port, "/api/invites", adaCookie).body()).arr
      assertEquals(adaRows.length, 2)
      val named = adaRows.map(row => row("toId").str -> row("handle").str).toMap
      assertEquals(named, Map(bea -> "bea", cam -> "cam"))
      val cyraRows = ujson.read(get(port, "/api/invites", cyraCookie).body()).arr
      assertEquals(cyraRows.length, 0)

  test("creating a room without a session is unauthenticated"):
    withServer: (port, database) =>
      val response = postJson(port, "", "/api/rooms", """{"name":"Night Watch"}""")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM rooms"), 0L)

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

  private def createRoom(port: Int, session: String, name: String): String =
    val response = postJson(port, session, "/api/rooms", s"""{"name":"$name"}""")
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def postInvite(port: Int, session: String, roomId: String, accountId: String): HttpResponse[String] =
    postJson(port, session, "/api/rooms/" + roomId + "/invites", s"""{"accountId":"$accountId"}""")

  private def acceptInvite(port: Int, session: String, inviteId: String): HttpResponse[String] =
    postJson(port, session, "/api/invites/" + inviteId + "/accept", "")

  private def revokeInvite(port: Int, session: String, inviteId: String): HttpResponse[String] =
    postJson(port, session, "/api/invites/" + inviteId + "/revoke", "")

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

  private def postJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    send(jsonRequest(port, session, path, "POST", body))

  private def patchJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    send(jsonRequest(port, session, path, "PATCH", body))

  private def jsonRequest(port: Int, session: String, path: String, method: String, body: String): HttpRequest =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
    val withCookie =
      if session.isEmpty then builder
      else builder.header("cookie", "vesper_session=" + session)
    withCookie.method(method, HttpRequest.BodyPublishers.ofString(body)).build()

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

  private def memberCount(database: Path, accountId: String): Long =
    scalar(database, "SELECT COUNT(*) FROM memberships WHERE account_id = '" + accountId + "'")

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

  private def insertMembership(database: Path, roomId: String, accountId: String): Unit =
    withConnection(database) { connection =>
      val statement = connection.prepareStatement("INSERT INTO memberships(room_id, account_id) VALUES (?, ?)")
      try
        statement.setString(1, roomId)
        statement.setString(2, accountId)
        statement.executeUpdate()
      finally statement.close()
      ()
    }

  private def withConnection[A](database: Path)(read: Connection => A): A =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val pragma = connection.createStatement()
      try pragma.execute("PRAGMA busy_timeout = 5000")
      finally pragma.close()
      read(connection)
    finally connection.close()
