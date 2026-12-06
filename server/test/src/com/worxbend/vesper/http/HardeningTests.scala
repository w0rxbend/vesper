package com.worxbend.vesper.http

import java.io.InputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URI
import java.net.http.HttpRequest
import java.net.http.WebSocketHandshakeException
import java.nio.charset.StandardCharsets
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit

import com.worxbend.vesper.TestKit

import scala.concurrent.duration.Duration as ScalaDuration

class HardeningTests extends munit.FunSuite:
  override val munitTimeout: ScalaDuration = ScalaDuration(120, "s")

  test("a socket from a foreign origin, or with no origin, is refused with 403"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      assertEquals(refusedSocket(server, ada, Some("https://evil.example")), 403)
      assertEquals(refusedSocket(server, ada, None), 403)
      val allowed = server.connect(ada)
      try
        allowed.send("""{"type":"ping"}""")
        allowed.await(TestKit.frameType("pong"))
      finally allowed.close()

  test("a POST from a foreign origin is 403 and changes nothing"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val forged = server.send(
        server
          .request("/api/rooms")
          .header("cookie", "vesper_session=" + ada.cookie)
          .header("content-type", "application/json")
          .header("origin", "https://evil.example")
          .POST(HttpRequest.BodyPublishers.ofString("""{"name":"Forged"}"""))
          .build(),
      )
      assertEquals(forged.statusCode(), 403)
      assertEquals(ujson.read(forged.body())("error").str, "origin")
      val referer = server.send(
        server
          .request("/api/rooms")
          .header("cookie", "vesper_session=" + ada.cookie)
          .header("content-type", "application/json")
          .header("referer", "https://evil.example/page")
          .POST(HttpRequest.BodyPublishers.ofString("""{"name":"Forged"}"""))
          .build(),
      )
      assertEquals(referer.statusCode(), 403)
      val rooms = ujson.read(server.get("/api/rooms", ada.cookie).body())("rooms").arr
      assert(rooms.isEmpty, rooms.toString)

  test("a JSON body with another content type is 415"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val response = server.send(
        server
          .request("/api/rooms")
          .header("cookie", "vesper_session=" + ada.cookie)
          .header("content-type", "text/plain")
          .header("origin", TestKit.AllowedOrigin)
          .POST(HttpRequest.BodyPublishers.ofString("""{"name":"Plain"}"""))
          .build(),
      )
      assertEquals(response.statusCode(), 415)

  test("a JSON body over 64 KiB is 413"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      // The cap is the Content-Length. Bytes sent after the close reset the socket
      // before the 413 is read, so this request declares the length and sends none.
      assertEquals(statusOfUnsentBody(server.port, ada.cookie), 413)

  test("every response carries the security headers and API answers are not cached"):
    TestKit.withServer: server =>
      val health = server.get("/health")
      assertEquals(health.headers().firstValue("x-content-type-options").orElse(""), "nosniff")
      assertEquals(health.headers().firstValue("x-frame-options").orElse(""), "DENY")
      assertEquals(health.headers().firstValue("referrer-policy").orElse(""), "no-referrer")
      val api = server.get("/api/account")
      assertEquals(api.statusCode(), 401)
      assertEquals(api.headers().firstValue("cache-control").orElse(""), "no-store")
      assertEquals(api.headers().firstValue("x-content-type-options").orElse(""), "nosniff")

  test("a frame over 16 KiB closes the socket with a 1009 closing frame"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val socket = server.connect(ada)
      try
        socket.send(ujson.Obj("type" -> "ping", "pad" -> ("x" * (17 * 1024))).render())
        val closing = socket.await(TestKit.frameType("error"))
        assertEquals(closing("error").str, "too_large")
        assertEquals(closing("closeCode").num.toInt, 1009)
        socket.awaitClose()
      finally socket.close()

  test("more than 30 commands in 10 seconds closes the socket with a 1008 closing frame"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val socket = server.connect(ada)
      try
        (1 to 31).foreach(_ => socket.send("""{"type":"ping"}"""))
        val closing = socket.await(frame => frame("type").str == "error")
        assertEquals(closing("error").str, "rate_limited")
        assertEquals(closing("closeCode").num.toInt, 1008)
        socket.awaitClose()
      finally socket.close()

  test("an account's ninth open socket is closed with a 1008 closing frame"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val kept = (1 to 8).map(_ => server.connect(ada))
      try
        kept.foreach { socket =>
          socket.send("""{"type":"ping"}""")
          socket.await(TestKit.frameType("pong"))
        }
        val ninth = server.connect(ada)
        try
          val closing = ninth.await(TestKit.frameType("error"))
          assertEquals(closing("error").str, "too_many_sockets")
          assertEquals(closing("closeCode").num.toInt, 1008)
          ninth.awaitClose()
        finally ninth.close()
        assert(kept.forall(!_.isClosed))
      finally kept.foreach(_.close())

  test("the socket handshake never agrees to permessage-deflate"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val raw = new java.net.Socket("127.0.0.1", server.port)
      try
        raw.setSoTimeout(5000)
        val handshake =
          "GET /ws HTTP/1.1\r\n" +
            s"Host: 127.0.0.1:${server.port}\r\n" +
            "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n" +
            "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n" +
            s"Origin: ${TestKit.AllowedOrigin}\r\n" +
            s"Cookie: vesper_session=${ada.cookie}\r\n\r\n"
        raw.getOutputStream.write(handshake.getBytes(java.nio.charset.StandardCharsets.US_ASCII))
        val reader = new java.io.BufferedReader(new java.io.InputStreamReader(raw.getInputStream))
        val head = Iterator.continually(reader.readLine()).takeWhile(line => line != null && line.nonEmpty).toVector
        assert(head.head.contains(" 101 "), head.mkString("\n"))
        assert(!head.exists(_.toLowerCase(java.util.Locale.ROOT).startsWith("sec-websocket-extensions")), head.mkString("\n"))
      finally raw.close()

  test("30 commands in 10 seconds keep the socket open"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val socket = server.connect(ada)
      try
        (1 to 30).foreach(_ => socket.send("""{"type":"ping"}"""))
        (1 to 30).foreach(_ => socket.await(TestKit.frameType("pong")))
        socket.never(TestKit.frameType("error"))
        assert(!socket.isClosed)
      finally socket.close()

  test("wrong passwords from one blocked address do not lock the owner out from another address"):
    val config = com.worxbend.vesper.AppConfig.local(TestKit.tempDatabase()).copy(trustProxy = true)
    TestKit.withServer(config): server =>
      server.post(
        "/api/accounts",
        s"""{"email":"ada@example.com","password":"${TestKit.Password}","handle":"ada","displayName":"Ada"}""",
      )
      val attempts = (1 to 10).map(_ => signIn(server, "ada@example.com", "wrong-password", "10.0.0.9").statusCode())
      assertEquals(attempts, Vector.fill(10)(401))
      val limited = signIn(server, "ada@example.com", "wrong-password", "10.0.0.9")
      assertEquals(limited.statusCode(), 429)
      assertEquals(ujson.read(limited.body())("error").str, "limited")
      assert(limited.headers().firstValue("retry-after").isPresent)
      (1 to 5).foreach(_ => assertEquals(signIn(server, "ada@example.com", "wrong-password", "10.0.0.9").statusCode(), 429))
      assertEquals(signIn(server, "ada@example.com", TestKit.Password, "10.0.1.1").statusCode(), 200)

  test("addresses in one IPv6 /64 share one sign-in budget"):
    val config = com.worxbend.vesper.AppConfig.local(TestKit.tempDatabase()).copy(trustProxy = true)
    TestKit.withServer(config): server =>
      val attempts =
        (1 to 10).map(n => signIn(server, s"nobody$n@example.com", "wrong-password", s"2001:db8:1:2::$n").statusCode())
      assertEquals(attempts, Vector.fill(10)(401))
      assertEquals(signIn(server, "other@example.com", "wrong-password", "2001:db8:1:2:ffff::1").statusCode(), 429)
      assertEquals(signIn(server, "other@example.com", "wrong-password", "2001:db8:1:3::1").statusCode(), 401)

  test("sign-in is limited to 10 attempts per 15 minutes per address, across emails"):
    val config = com.worxbend.vesper.AppConfig.local(TestKit.tempDatabase()).copy(trustProxy = true)
    TestKit.withServer(config): server =>
      val attempts = (1 to 10).map(n => signIn(server, s"nobody$n@example.com", "wrong-password", "10.0.0.9").statusCode())
      assertEquals(attempts, Vector.fill(10)(401))
      assertEquals(signIn(server, "other@example.com", "wrong-password", "10.0.0.9").statusCode(), 429)
      assertEquals(signIn(server, "other@example.com", "wrong-password", "10.0.0.10").statusCode(), 401)

  test("the secure cookie setting issues a __Host- cookie with Secure"):
    val config = com.worxbend.vesper.AppConfig.local(TestKit.tempDatabase()).copy(secureCookie = true)
    TestKit.withServer(config): server =>
      server.post(
        "/api/accounts",
        s"""{"email":"ada@example.com","password":"${TestKit.Password}","handle":"ada","displayName":"Ada"}""",
      )
      val signedIn = server.post("/api/session", s"""{"email":"ada@example.com","password":"${TestKit.Password}"}""")
      val cookie = signedIn.headers().firstValue("set-cookie").orElse("")
      assert(cookie.startsWith("__Host-vesper_session="), cookie)
      assert(cookie.contains("Secure"), cookie)
      assert(cookie.contains("HttpOnly"), cookie)
      assert(cookie.contains("Path=/"), cookie)

  private val OversizedBodyBytes: Int = 70 * 1024
  private val SocketWaitMillis: Int = 5_000

  /** Status from a JSON POST whose Content-Length is over the cap and whose body is never sent. */
  private def statusOfUnsentBody(port: Int, cookie: String): Int =
    val socket = new Socket()
    try
      socket.connect(new InetSocketAddress("127.0.0.1", port), SocketWaitMillis)
      socket.setSoTimeout(SocketWaitMillis)
      val out = socket.getOutputStream
      out.write(unsentBodyHead(port, cookie))
      out.flush()
      httpStatus(readAsciiLine(socket.getInputStream))
    finally socket.close()

  private def unsentBodyHead(port: Int, cookie: String): Array[Byte] =
    val request =
      s"POST /api/rooms HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n" +
        "Content-Type: application/json\r\n" +
        s"Content-Length: $OversizedBodyBytes\r\n" +
        s"Cookie: vesper_session=$cookie\r\n" +
        s"Origin: ${TestKit.AllowedOrigin}\r\n" +
        "Connection: close\r\n\r\n"
    request.getBytes(StandardCharsets.US_ASCII)

  private def readAsciiLine(input: InputStream): String =
    Iterator
      .continually(input.read())
      .takeWhile(byte => byte >= 0 && byte != '\n')
      .filterNot(_ == '\r')
      .map(_.toChar)
      .mkString

  private def httpStatus(statusLine: String): Int =
    val code = statusLine.split(' ').lift(1).flatMap(_.toIntOption)
    code match
      case Some(status) => status
      case None => fail(s"no status line: $statusLine")

  private def signIn(server: TestKit.Server, email: String, password: String, address: String) =
    server.send(
      server
        .request("/api/session")
        .header("content-type", "application/json")
        .header("origin", TestKit.AllowedOrigin)
        .header("x-forwarded-for", address)
        .POST(HttpRequest.BodyPublishers.ofString(s"""{"email":"$email","password":"$password"}"""))
        .build(),
    )

  private def refusedSocket(server: TestKit.Server, member: TestKit.Member, origin: Option[String]): Int =
    val builder = TestKit.http.newWebSocketBuilder().header("cookie", "vesper_session=" + member.cookie)
    val withOrigin = origin.fold(builder)(value => builder.header("origin", value))
    try
      withOrigin
        .buildAsync(URI.create(s"ws://127.0.0.1:${server.port}/ws"), new java.net.http.WebSocket.Listener {})
        .get(5, TimeUnit.SECONDS)
        .abort()
      fail("socket upgraded")
    catch
      case failure: ExecutionException =>
        failure.getCause match
          case handshake: WebSocketHandshakeException => handshake.getResponse.statusCode()
          case other => fail("expected a refused handshake", other)
