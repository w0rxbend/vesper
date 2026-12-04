package com.worxbend.vesper.contact

import java.net.URI
import java.net.URLEncoder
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

class ContactTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(30)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("search matches handle and display name and never email"):
    withServer: (port, _) =>
      val ada = register(port, "hidden.ada@example.com", "ada_lovelace", "Ada Lovelace")
      val alan = register(port, "lovelace.fan@example.com", "alan", "Alan Turing")
      val cookie = signIn(port, "hidden.ada@example.com")
      val byHandle = search(port, cookie, "LOVELACE")
      assertEquals(byHandle.statusCode(), 200)
      val handleHits = ujson.read(byHandle.body()).arr
      assertEquals(handleHits.length, 1)
      assertEquals(handleHits(0)("id").str, ada)
      assertEquals(handleHits(0)("handle").str, "ada_lovelace")
      assertEquals(handleHits(0)("displayName").str, "Ada Lovelace")
      assertEquals(handleHits(0).obj.contains("email"), false)
      assert(!byHandle.body().contains("hidden.ada@example.com"))
      assert(!byHandle.body().contains("lovelace.fan@example.com"))
      val byName = search(port, cookie, "turing")
      val nameHits = ujson.read(byName.body()).arr
      assertEquals(nameHits.length, 1)
      assertEquals(nameHits(0)("id").str, alan)
      assert(!byName.body().contains("@"))
      val byEmail = search(port, cookie, "hidden.ada")
      assertEquals(ujson.read(byEmail.body()).arr.length, 0)

  test("search treats underscore as a literal character"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada_lovelace", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val cookie = signIn(port, "ada@example.com")
      val literal = search(port, cookie, "a_")
      assertEquals(literal.statusCode(), 200)
      val hits = ujson.read(literal.body()).arr
      assertEquals(hits.length, 1)
      assertEquals(hits(0)("id").str, ada)

  test("an empty account query returns no accounts"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val response = search(port, cookie, "")
      assertEquals(response.statusCode(), 200)
      assertEquals(ujson.read(response.body()).arr.length, 0)

  test("a one-character query finds nothing and a broad query returns at most 20 accounts"):
    withServer: (port, database) =>
      register(port, "ada@example.com", "ada", "Ada")
      (1 to 25).foreach(n => insertAccount(database, s"user$n"))
      val cookie = signIn(port, "ada@example.com")
      assertEquals(ujson.read(search(port, cookie, "u").body()).arr.length, 0)
      val broad = search(port, cookie, "us")
      assertEquals(broad.statusCode(), 200)
      assertEquals(ujson.read(broad.body()).arr.length, 20)

  test("searching without a session is unauthenticated"):
    withServer: (port, _) =>
      val response = search(port, "", "ada")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  test("a contact request to oneself is refused"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val response = postRequest(port, cookie, ada)
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contact_requests"), 0L)

  test("a second pending contact request returns the same row"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val cookie = signIn(port, "ada@example.com")
      val first = postRequest(port, cookie, bea)
      assertEquals(first.statusCode(), 200)
      val firstBody = ujson.read(first.body())
      assertEquals(firstBody("fromId").str, ada)
      assertEquals(firstBody("toId").str, bea)
      assertEquals(firstBody("status").str, "pending")
      UUID.fromString(firstBody("id").str)
      val second = postRequest(port, cookie, bea)
      assertEquals(second.statusCode(), 200)
      assertEquals(ujson.read(second.body()), firstBody)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contact_requests"), 1L)

  test("accepting a contact request creates one contact pair"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val requested = postRequest(port, adaCookie, bea)
      assertEquals(requested.statusCode(), 200)
      val requestId = ujson.read(requested.body())("id").str
      val accepted = postAction(port, beaCookie, requestId, "accept")
      assertEquals(accepted.statusCode(), 200)
      val body = ujson.read(accepted.body())
      assertEquals(body("id").str, requestId)
      assertEquals(body("fromId").str, ada)
      assertEquals(body("toId").str, bea)
      assertEquals(body("status").str, "accepted")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contacts"), 1L)
      val low = text(database, "SELECT account_low FROM contacts")
      val high = text(database, "SELECT account_high FROM contacts")
      assertEquals(Set(low, high), Set(ada, bea))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contact_requests WHERE status = 'pending'"), 0L)

  test("the sender cannot accept their own contact request"):
    withServer: (port, database) =>
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "ada@example.com", "ada", "Ada")
      val adaCookie = signIn(port, "ada@example.com")
      val requested = postRequest(port, adaCookie, bea)
      assertEquals(requested.statusCode(), 200)
      val requestId = ujson.read(requested.body())("id").str
      val accepted = postAction(port, adaCookie, requestId, "accept")
      assertNotAllowed(accepted)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contacts"), 0L)

  test("declining a contact request stores declined and creates no contact"):
    withServer: (port, database) =>
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "ada@example.com", "ada", "Ada")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val requested = postRequest(port, adaCookie, bea)
      assertEquals(requested.statusCode(), 200)
      val requestId = ujson.read(requested.body())("id").str
      val declined = postAction(port, beaCookie, requestId, "decline")
      assertEquals(declined.statusCode(), 200)
      val body = ujson.read(declined.body())
      assertEquals(body("id").str, requestId)
      assertEquals(body("status").str, "declined")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contacts"), 0L)
      assertEquals(text(database, "SELECT status FROM contact_requests"), "declined")

  test("removing a contact leaves memberships in place"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val requested = postRequest(port, adaCookie, bea)
      assertEquals(requested.statusCode(), 200)
      val requestId = ujson.read(requested.body())("id").str
      assertEquals(postAction(port, beaCookie, requestId, "accept").statusCode(), 200)
      val roomId = UUID.randomUUID().toString
      insertMembership(database, roomId, ada)
      insertMembership(database, roomId, bea)
      val removed = deleteAt(port, adaCookie, "/api/contacts/" + bea)
      assertEquals(removed.statusCode(), 204)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contacts"), 0L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM memberships"), 2L)

  test("the 31st contact request in a day is limited"):
    withServer: (port, database) =>
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "ada@example.com", "ada", "Ada")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      (1 to 30).foreach { _ =>
        val requested = postRequest(port, adaCookie, bea)
        assertEquals(requested.statusCode(), 200)
        val requestId = ujson.read(requested.body())("id").str
        assertEquals(postAction(port, beaCookie, requestId, "decline").statusCode(), 200)
      }
      val limited = postRequest(port, adaCookie, bea)
      assertEquals(limited.statusCode(), 429)
      assertEquals(errorCode(limited), "limited")
      assertEquals(scalar(database, "SELECT COUNT(*) FROM contact_requests"), 30L)

  test("bookmarking oneself is refused"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val response = postJson(port, cookie, "/api/bookmarks", s"""{"accountId":"$ada"}""")
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM bookmarks"), 0L)

  test("a room bookmark without membership is refused"):
    withServer: (port, database) =>
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "ada@example.com", "ada", "Ada")
      val adaCookie = signIn(port, "ada@example.com")
      val missing = postJson(port, adaCookie, "/api/bookmarks", roomBookmark(UUID.randomUUID().toString))
      assertNotAllowed(missing)
      val roomId = UUID.randomUUID().toString
      insertMembership(database, roomId, bea)
      val nonMember = postJson(port, adaCookie, "/api/bookmarks", roomBookmark(roomId))
      assertNotAllowed(nonMember)
      assertEquals(errorMessage(missing), errorMessage(nonMember))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM bookmarks"), 0L)

  test("an account bookmark is private to its owner"):
    withServer: (port, database) =>
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "ada@example.com", "ada", "Ada")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val created = postJson(port, adaCookie, "/api/bookmarks", s"""{"accountId":"$bea"}""")
      assertEquals(created.statusCode(), 200)
      val body = ujson.read(created.body())
      assertEquals(body("accountId").str, bea)
      UUID.fromString(body("id").str)
      assertEquals(body.obj.contains("email"), false)
      val hidden = deleteAt(port, beaCookie, "/api/bookmarks/" + body("id").str)
      assertNotAllowed(hidden)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM bookmarks"), 1L)
      val removed = deleteAt(port, adaCookie, "/api/bookmarks/" + body("id").str)
      assertEquals(removed.statusCode(), 204)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM bookmarks"), 0L)

  test("a member can bookmark a room"):
    withServer: (port, database) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val cookie = signIn(port, "ada@example.com")
      val roomId = UUID.randomUUID().toString
      insertMembership(database, roomId, ada)
      val created = postJson(port, cookie, "/api/bookmarks", roomBookmark(roomId))
      assertEquals(created.statusCode(), 200)
      val body = ujson.read(created.body())
      assertEquals(body("roomId").str, roomId)
      UUID.fromString(body("id").str)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM bookmarks"), 1L)

  test("listing contacts without a session is unauthenticated"):
    withServer: (port, _) =>
      val response = get(port, "/api/contacts", "")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  test("a signed-in account lists only their contacts"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val cyra = register(port, "cyra@example.com", "cyra", "Cyra")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val cyraCookie = signIn(port, "cyra@example.com")
      val requested = postRequest(port, adaCookie, bea)
      assertEquals(requested.statusCode(), 200)
      val requestId = ujson.read(requested.body())("id").str
      assertEquals(postAction(port, beaCookie, requestId, "accept").statusCode(), 200)
      assertEquals(postRequest(port, adaCookie, cyra).statusCode(), 200)
      val listed = get(port, "/api/contacts", adaCookie)
      assertEquals(listed.statusCode(), 200)
      val rows = ujson.read(listed.body()).arr
      assertEquals(rows.length, 1)
      assertEquals(rows(0)("id").str, bea)
      assertEquals(rows(0)("handle").str, "bea")
      assertEquals(rows(0)("displayName").str, "Bea")
      assertEquals(rows(0).obj.contains("email"), false)
      assert(!listed.body().contains("@"))
      val beaRows = ujson.read(get(port, "/api/contacts", beaCookie).body()).arr
      assertEquals(beaRows.length, 1)
      assertEquals(beaRows(0)("id").str, ada)
      val cyraRows = ujson.read(get(port, "/api/contacts", cyraCookie).body()).arr
      assertEquals(cyraRows.length, 0)

  test("listing contact requests without a session is unauthenticated"):
    withServer: (port, _) =>
      val response = get(port, "/api/contact-requests", "")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  test("a signed-in account lists only their contact requests"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "cyra@example.com", "cyra", "Cyra")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val cyraCookie = signIn(port, "cyra@example.com")
      val requested = postRequest(port, adaCookie, bea)
      assertEquals(requested.statusCode(), 200)
      val requestId = ujson.read(requested.body())("id").str
      val listed = get(port, "/api/contact-requests", beaCookie)
      assertEquals(listed.statusCode(), 200)
      val rows = ujson.read(listed.body()).arr
      assertEquals(rows.length, 1)
      assertEquals(rows(0)("id").str, requestId)
      assertEquals(rows(0)("fromId").str, ada)
      assertEquals(rows(0)("toId").str, bea)
      assertEquals(rows(0)("status").str, "pending")
      assertEquals(rows(0)("handle").str, "ada")
      assertEquals(rows(0)("displayName").str, "Ada")
      assertEquals(rows(0).obj.contains("email"), false)
      assert(!listed.body().contains("@"))
      val adaRows = ujson.read(get(port, "/api/contact-requests", adaCookie).body()).arr
      assertEquals(adaRows.length, 1)
      assertEquals(adaRows(0)("id").str, requestId)
      val cyraRows = ujson.read(get(port, "/api/contact-requests", cyraCookie).body()).arr
      assertEquals(cyraRows.length, 0)

  test("listing bookmarks without a session is unauthenticated"):
    withServer: (port, _) =>
      val response = get(port, "/api/bookmarks", "")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  test("a signed-in account lists only their bookmarks"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "cyra@example.com", "cyra", "Cyra")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val cyraCookie = signIn(port, "cyra@example.com")
      val requested = postRequest(port, adaCookie, bea)
      val requestId = ujson.read(requested.body())("id").str
      assertEquals(postAction(port, beaCookie, requestId, "accept").statusCode(), 200)
      assertEquals(postJson(port, adaCookie, "/api/bookmarks", s"""{"accountId":"$bea"}""").statusCode(), 200)
      val roomId = ujson.read(postJson(port, adaCookie, "/api/rooms", """{"name":"Night Watch"}""").body())("id").str
      assertEquals(postJson(port, adaCookie, "/api/bookmarks", roomBookmark(roomId)).statusCode(), 200)
      val directId = ujson.read(
        postJson(port, adaCookie, "/api/rooms/direct", s"""{"accountId":"$bea"}""").body(),
      )("id").str
      assertEquals(postJson(port, adaCookie, "/api/bookmarks", roomBookmark(directId)).statusCode(), 200)
      assertEquals(postJson(port, cyraCookie, "/api/bookmarks", s"""{"accountId":"$ada"}""").statusCode(), 200)
      val listed = get(port, "/api/bookmarks", adaCookie)
      assertEquals(listed.statusCode(), 200)
      assert(!listed.body().contains("@"))
      val rows = ujson.read(listed.body()).arr
      assertEquals(rows.length, 3)
      assertBookmarkRows(rows, bea, roomId, directId)
      val cyraRows = ujson.read(get(port, "/api/bookmarks", cyraCookie).body()).arr
      assertEquals(cyraRows.length, 1)
      assertEquals(cyraRows(0)("accountId").str, ada)
      assertEquals(cyraRows(0).obj.contains("roomId"), false)
      assert(!cyraRows(0).obj.contains("email"))

  private def assertBookmarkRows(
    rows: scala.collection.mutable.ArrayBuffer[ujson.Value],
    bea: String,
    roomId: String,
    directId: String,
  ): Unit =
    val accounts = rows.filter(_.obj.contains("accountId"))
    val rooms = rows.filter(_.obj.contains("roomId"))
    assertEquals(accounts.length, 1)
    assertEquals(rooms.length, 2)
    assertEquals(accounts(0)("accountId").str, bea)
    assertEquals(accounts(0)("handle").str, "bea")
    assertEquals(accounts(0)("displayName").str, "Bea")
    assertEquals(accounts(0).obj.contains("roomId"), false)
    assertEquals(accounts(0).obj.contains("email"), false)
    assertEquals(roomNames(rooms), Map(roomId -> "Night Watch", directId -> "Bea"))

  private def roomNames(rows: Iterable[ujson.Value]): Map[String, String] =
    rows.map(row => row("roomId").str -> row("name").str).toMap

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

  private def search(port: Int, session: String, query: String): HttpResponse[String] =
    val encoded = URLEncoder.encode(query, StandardCharsets.UTF_8)
    get(port, "/api/accounts?q=" + encoded, session)

  private def postRequest(port: Int, session: String, accountId: String): HttpResponse[String] =
    postJson(port, session, "/api/contact-requests", s"""{"accountId":"$accountId"}""")

  private def postAction(port: Int, session: String, requestId: String, action: String): HttpResponse[String] =
    postJson(port, session, "/api/contact-requests/" + requestId + "/" + action, "")

  private def roomBookmark(roomId: String): String =
    s"""{"roomId":"$roomId"}"""

  private def assertInvalid(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 400)
    assertEquals(errorCode(response), "invalid")

  private def assertNotAllowed(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 403)
    assertEquals(errorCode(response), "denied")

  private def errorCode(response: HttpResponse[String]): String =
    ujson.read(response.body())("error").str

  private def errorMessage(response: HttpResponse[String]): String =
    ujson.read(response.body())("message").str

  private def postJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
    val request =
      if session.isEmpty then builder.POST(HttpRequest.BodyPublishers.ofString(body)).build()
      else
        builder
          .header("cookie", "vesper_session=" + session)
          .POST(HttpRequest.BodyPublishers.ofString(body))
          .build()
    send(request)

  private def get(port: Int, path: String, session: String): HttpResponse[String] =
    val builder = HttpRequest.newBuilder(URI.create(s"http://127.0.0.1:$port$path")).timeout(RequestWait)
    val request =
      if session.isEmpty then builder.GET().build()
      else builder.header("cookie", "vesper_session=" + session).GET().build()
    send(request)

  private def deleteAt(port: Int, session: String, path: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + session)
      .DELETE()
      .build()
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

  private def insertAccount(database: Path, handle: String): Unit =
    withConnection(database) { connection =>
      val statement = connection.prepareStatement(
        "INSERT INTO accounts(id, email, password_hash, handle, display_name) VALUES (?, ?, 'unused', ?, ?)"
      )
      try
        statement.setString(1, UUID.randomUUID().toString)
        statement.setString(2, handle + "@example.com")
        statement.setString(3, handle)
        statement.setString(4, handle)
        statement.executeUpdate()
      finally statement.close()
      ()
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
