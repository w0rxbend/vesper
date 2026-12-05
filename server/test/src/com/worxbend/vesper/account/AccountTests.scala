package com.worxbend.vesper.account

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.sql.DriverManager
import java.time.Duration
import java.util.HexFormat
import java.util.UUID

class AccountTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(30)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(90, "s")

  test("a new account can register, sign in, and be read"):
    withServer: (port, database) =>
      val created = postJson(
        port,
        "/api/accounts",
        registerJson("Ada@Example.com", "password12", "ada_lovelace", "Ada Lovelace"),
      )
      assertEquals(created.statusCode(), 200)
      assertEquals(created.headers().firstValue("set-cookie").isPresent, false)
      val account = ujson.read(created.body())
      assertEquals(account("email").str, "ada@example.com")
      assertEquals(account("handle").str, "ada_lovelace")
      assertEquals(account("displayName").str, "Ada Lovelace")
      UUID.fromString(account("id").str)
      assert(!created.body().contains("password"))
      val storedHash = text(database, "SELECT password_hash FROM accounts")
      assert(storedHash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$"))
      assert(!storedHash.contains("password12"))

      val signedIn = postJson(
        port,
        "/api/session",
        """{"email":"ADA@example.com","password":"password12"}""",
      )
      assertEquals(signedIn.statusCode(), 200)
      val sessionBody = ujson.read(signedIn.body())
      assertEquals(sessionBody("id").str, account("id").str)
      assertEquals(sessionBody("handle").str, "ada_lovelace")
      assertEquals(sessionBody("displayName").str, "Ada Lovelace")
      assertEquals(sessionBody.obj.contains("email"), false)
      val header = setCookie(signedIn)
      val rawCookie = assertSessionCookie(header)
      val storedToken = text(database, "SELECT token_hash FROM sessions")
      assertNotEquals(storedToken, rawCookie)
      assertEquals(storedToken, sha256Hex(rawCookie))
      val expiry = scalar(database, "SELECT expires_at FROM sessions")

      val seen = getAccount(port, rawCookie)
      assertEquals(seen.statusCode(), 200)
      val seenBody = ujson.read(seen.body())
      // The read adds the round 2 profile fields; the registration fields match.
      assertEquals(ujson.Obj.from(seenBody.obj.filter((key, _) => account.obj.contains(key))), account)
      assertEquals(seenBody("status").str, "online")
      assertEquals(seenBody("statusText").str, "")
      assertEquals(seenBody("accent").str, "#7c5cff")
      assertEquals(seenBody("avatarUrl"), ujson.Null)
      assertEquals(scalar(database, "SELECT expires_at FROM sessions"), expiry)

  test("a handle outside the pattern is invalid"):
    withServer: (port, database) =>
      val response = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ab", "Ada"),
      )
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM accounts"), 0L)

  test("a password shorter than 10 characters is invalid"):
    withServer: (port, database) =>
      val response = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "123456789", "ada", "Ada"),
      )
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM accounts"), 0L)

  test("a password longer than 200 characters is invalid"):
    withServer: (port, database) =>
      val response = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "a" * 201, "ada", "Ada"),
      )
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM accounts"), 0L)

  test("an empty display name is invalid"):
    withServer: (port, database) =>
      val response = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", ""),
      )
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM accounts"), 0L)

  test("a display name longer than 40 characters is invalid"):
    withServer: (port, database) =>
      val response = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "a" * 41),
      )
      assertInvalid(response)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM accounts"), 0L)

  test("a duplicate handle is a conflict"):
    withServer: (port, _) =>
      val first = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      assertEquals(first.statusCode(), 200)
      val second = postJson(
        port,
        "/api/accounts",
        registerJson("bea@example.com", "password12", "ada", "Bea"),
      )
      assertEquals(second.statusCode(), 409)
      assertEquals(errorCode(second), "conflict")
      val signIn = postJson(
        port,
        "/api/session",
        """{"email":"bea@example.com","password":"password12"}""",
      )
      assertDenied(signIn)

  test("a duplicate email is a conflict"):
    withServer: (port, _) =>
      val first = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      assertEquals(first.statusCode(), 200)
      val second = postJson(
        port,
        "/api/accounts",
        registerJson("Ada@Example.com", "password12", "ada_two", "Ada Two"),
      )
      assertEquals(second.statusCode(), 409)
      assertEquals(errorCode(second), "conflict")

  test("an unknown email is denied"):
    withServer: (port, _) =>
      val response = postJson(
        port,
        "/api/session",
        """{"email":"missing@example.com","password":"password12"}""",
      )
      assertDenied(response)

  test("a wrong password is denied with the same message as an unknown email"):
    withServer: (port, _) =>
      val created = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      assertEquals(created.statusCode(), 200)
      val wrong = postJson(
        port,
        "/api/session",
        """{"email":"ada@example.com","password":"password13"}""",
      )
      val unknown = postJson(
        port,
        "/api/session",
        """{"email":"missing@example.com","password":"password12"}""",
      )
      assertDenied(wrong)
      assertDenied(unknown)
      assertEquals(errorMessage(wrong), errorMessage(unknown))

  test("the sixth registration from one address in an hour is limited and stores nothing"):
    withServer: (port, database) =>
      (1 to 5).foreach { _ =>
        val rejected = postJson(port, "/api/accounts", "not-json")
        assertInvalid(rejected)
      }
      val sixth = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      assertEquals(sixth.statusCode(), 429)
      assertEquals(errorCode(sixth), "limited")
      val signIn = postJson(
        port,
        "/api/session",
        """{"email":"ada@example.com","password":"password12"}""",
      )
      assertDenied(signIn)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM accounts"), 0L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM registration_attempts"), 6L)
      assertEquals(
        text(database, "SELECT client_address FROM registration_attempts LIMIT 1"),
        "127.0.0.1",
      )

  test("sign-out deletes the session and the old cookie fails"):
    withServer: (port, database) =>
      val created = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      assertEquals(created.statusCode(), 200)
      val signedIn = postJson(
        port,
        "/api/session",
        """{"email":"ada@example.com","password":"password12"}""",
      )
      val rawCookie = assertSessionCookie(setCookie(signedIn))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM sessions"), 1L)
      val signedOut = deleteSession(port, rawCookie)
      assertEquals(signedOut.statusCode(), 204)
      val cleared = setCookie(signedOut)
      assert(cleared.contains("Max-Age=0"))
      assert(cleared.contains("HttpOnly"))
      assert(cleared.contains("SameSite=Lax"))
      assert(cleared.contains("Path=/"))
      assert(!cookieFlags(cleared).contains("secure"))
      assertEquals(scalar(database, "SELECT COUNT(*) FROM sessions"), 0L)
      val again = getAccount(port, rawCookie)
      assertEquals(again.statusCode(), 401)
      assertEquals(errorCode(again), "unauthenticated")

  test("the signed-in account can change the display name"):
    withServer: (port, _) =>
      val created = postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      val rawCookie = assertSessionCookie(setCookie(postJson(
        port,
        "/api/session",
        """{"email":"ada@example.com","password":"password12"}""",
      )))
      val renamed = patchAccount(port, rawCookie, """{"displayName":"Ada L"}""")
      assertEquals(renamed.statusCode(), 200)
      val body = ujson.read(renamed.body())
      assertEquals(body("displayName").str, "Ada L")
      assertEquals(body("handle").str, "ada")
      assertEquals(body("id").str, ujson.read(created.body())("id").str)
      val seen = getAccount(port, rawCookie)
      assertEquals(ujson.read(seen.body())("displayName").str, "Ada L")

  test("reading the account without a session is unauthenticated"):
    withServer: (port, _) =>
      val response = getAccount(port, "")
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  test("an expired session is unauthenticated"):
    withServer: (port, database) =>
      postJson(
        port,
        "/api/accounts",
        registerJson("ada@example.com", "password12", "ada", "Ada"),
      )
      val rawCookie = assertSessionCookie(setCookie(postJson(
        port,
        "/api/session",
        """{"email":"ada@example.com","password":"password12"}""",
      )))
      update(database, "UPDATE sessions SET expires_at = 0")
      val response = getAccount(port, rawCookie)
      assertEquals(response.statusCode(), 401)
      assertEquals(errorCode(response), "unauthenticated")

  private def withServer(check: (Int, Path) => Unit): Unit =
    val database = Files.createTempDirectory("vesper").resolve("vesper.sqlite")
    val running = com.worxbend.vesper.App.listen(database, 0)
    try check(running.port, database)
    finally running.stop()

  private def registerJson(email: String, password: String, handle: String, displayName: String): String =
    s"""{"email":"$email","password":"$password","handle":"$handle","displayName":"$displayName"}"""

  private def assertInvalid(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 400)
    assertEquals(errorCode(response), "invalid")

  private def assertDenied(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 401)
    assertEquals(errorCode(response), "denied")

  private def errorCode(response: HttpResponse[String]): String =
    ujson.read(response.body())("error").str

  private def errorMessage(response: HttpResponse[String]): String =
    ujson.read(response.body())("message").str

  private def postJson(port: Int, path: String, body: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
      .POST(HttpRequest.BodyPublishers.ofString(body))
      .build()
    send(request)

  private def getAccount(port: Int, session: String): HttpResponse[String] =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/account"))
      .timeout(RequestWait)
    val request =
      if session.isEmpty then builder.GET().build()
      else builder.header("cookie", "vesper_session=" + session).GET().build()
    send(request)

  private def patchAccount(port: Int, session: String, body: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/account"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
      .header("cookie", "vesper_session=" + session)
      .method("PATCH", HttpRequest.BodyPublishers.ofString(body))
      .build()
    send(request)

  private def deleteSession(port: Int, session: String): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/api/session"))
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

  private def setCookie(response: HttpResponse[String]): String =
    val headers = response.headers().allValues("set-cookie")
    assertEquals(headers.size(), 1)
    headers.get(0)

  private def assertSessionCookie(header: String): String =
    assert(header.startsWith("vesper_session="))
    assert(header.contains("HttpOnly"))
    assert(header.contains("SameSite=Lax"))
    assert(header.contains("Path=/"))
    assert(header.contains("Max-Age=1209600"))
    assert(!cookieFlags(header).contains("secure"))
    val raw = header.substring("vesper_session=".length).takeWhile(_ != ';')
    assertEquals(raw.length, 64)
    raw

  private def cookieFlags(header: String): Seq[String] =
    header.split(";").map(_.trim.toLowerCase).toSeq

  private def sha256Hex(raw: String): String =
    val digest = MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8))
    HexFormat.of().formatHex(digest)

  private def scalar(database: Path, sql: String): Long =
    query(database, sql, _.getLong(1))

  private def text(database: Path, sql: String): String =
    query(database, sql, _.getString(1))

  private def query[A](database: Path, sql: String, read: java.sql.ResultSet => A): A =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try
        val rows = statement.executeQuery(sql)
        try
          assert(rows.next())
          read(rows)
        finally rows.close()
      finally statement.close()
    finally connection.close()

  private def update(database: Path, sql: String): Unit =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try statement.executeUpdate(sql)
      finally statement.close()
    finally connection.close()
