package com.worxbend.vesper.socket

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.WebSocket
import java.net.http.WebSocketHandshakeException
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ExecutionException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import scala.concurrent.duration.Duration as ScalaDuration

class RoomSocketTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(30)
  private val FrameWait = Duration.ofSeconds(5)
  private val QuietWait = Duration.ofMillis(800)

  override val munitTimeout: ScalaDuration = ScalaDuration(120, "s")

  test("a missing session is closed before a token is signed"):
    withServer: (port, _) =>
      val response = refusedHandshake(port, None)
      assertEquals(response.statusCode(), 401)
      assertEquals(ujson.read(response.body())("error").str, "unauthenticated")
      assert(!response.body().contains("token"))

  test("a dead session is closed before a token is signed"):
    withServer: (port, _) =>
      val response = refusedHandshake(port, Some("not-a-session"))
      assertEquals(response.statusCode(), 401)
      assertEquals(ujson.read(response.body())("error").str, "unauthenticated")
      assert(!response.body().contains("token"))

  test("a non-member is closed before a token is signed"):
    withServer: (port, _) =>
      register(port, "ada@example.com", "ada", "Ada")
      register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val bea = connect(port, beaCookie)
      try
        bea.send(joinCommand(roomId))
        val frame = bea.await(isDenied)
        assert(!frame.obj.contains("token"))
        assert(!frame.render().contains("eyJ"))
        bea.awaitClose()
      finally bea.close()

  test("two joined members both receive one committed message"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = openDirect(port, adaCookie, bea)
      val adaSocket = connect(port, adaCookie)
      val beaSocket = connect(port, beaCookie)
      try
        adaSocket.send(joinCommand(roomId))
        beaSocket.send(joinCommand(roomId))
        val adaRoster = adaSocket.await(rosterOf(roomId, Set(ada, bea)))
        val beaRoster = beaSocket.await(rosterOf(roomId, Set(ada, bea)))
        assertEquals(adaRoster("callMode").str, "idle")
        assertEquals(beaRoster("callMode").str, "idle")
        val posted = postMessage(port, adaCookie, roomId, "hello", UUID.randomUUID().toString)
        assertEquals(posted.statusCode(), 200)
        val messageId = ujson.read(posted.body())("id").str
        val adaFrame = adaSocket.await(isMessage(messageId))
        val beaFrame = beaSocket.await(isMessage(messageId))
        assertEquals(adaFrame("body").str, "hello")
        assertEquals(beaFrame("body").str, "hello")
        assertEquals(adaFrame("authorId").str, ada)
        assertEquals(beaFrame("roomId").str, roomId)
        assertEquals(adaFrame("kind").str, "text")
        assert(!adaFrame.obj.contains("token"))
      finally
        adaSocket.close()
        beaSocket.close()

  // Members who are not looking at the room still get its messages: their room list, unread
  // counts, and message notifications follow them. Accounts outside the room get nothing.
  test("a connected member who has not joined receives the commit and a non-member does not"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "cyd@example.com", "cyd", "Cyd")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val cyCookie = signIn(port, "cyd@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = openDirect(port, adaCookie, bea)
      val adaSocket = connect(port, adaCookie)
      val beaSocket = connect(port, beaCookie)
      val cySocket = connect(port, cyCookie)
      try
        adaSocket.send(joinCommand(roomId))
        adaSocket.await(rosterOf(roomId, Set(ada)))
        val posted = postMessage(port, adaCookie, roomId, "for-members", UUID.randomUUID().toString)
        assertEquals(posted.statusCode(), 200)
        val messageId = ujson.read(posted.body())("id").str
        adaSocket.await(isMessage(messageId))
        val beaFrame = beaSocket.await(isMessage(messageId))
        assertEquals(beaFrame("roomId").str, roomId)
        cySocket.quiet()
      finally
        adaSocket.close()
        beaSocket.close()
        cySocket.close()

  test("a later join does not receive an earlier message"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = openDirect(port, adaCookie, bea)
      val adaSocket = connect(port, adaCookie)
      try
        adaSocket.send(joinCommand(roomId))
        adaSocket.await(rosterOf(roomId, Set(ada)))
        val posted = postMessage(port, adaCookie, roomId, "before-bea", UUID.randomUUID().toString)
        assertEquals(posted.statusCode(), 200)
        val messageId = ujson.read(posted.body())("id").str
        adaSocket.await(isMessage(messageId))
        val beaSocket = connect(port, beaCookie)
        try
          beaSocket.send(joinCommand(roomId))
          beaSocket.await(rosterOf(roomId, Set(ada, bea)))
          beaSocket.quiet()
        finally beaSocket.close()
      finally adaSocket.close()

  test("a failed commit pushes nothing"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = openDirect(port, adaCookie, bea)
      val adaSocket = connect(port, adaCookie)
      val beaSocket = connect(port, beaCookie)
      try
        adaSocket.send(joinCommand(roomId))
        beaSocket.send(joinCommand(roomId))
        adaSocket.await(rosterOf(roomId, Set(ada, bea)))
        beaSocket.await(rosterOf(roomId, Set(ada, bea)))
        val clientMessageId = UUID.randomUUID().toString
        val posted = postMessage(port, adaCookie, roomId, "first body", clientMessageId)
        assertEquals(posted.statusCode(), 200)
        val messageId = ujson.read(posted.body())("id").str
        adaSocket.await(isMessage(messageId))
        beaSocket.await(isMessage(messageId))
        val conflict = postMessage(port, adaCookie, roomId, "other body", clientMessageId)
        assertEquals(conflict.statusCode(), 409)
        assertEquals(ujson.read(conflict.body())("error").str, "conflict")
        adaSocket.quiet()
        beaSocket.quiet()
      finally
        adaSocket.close()
        beaSocket.close()

  test("a signed-in member who has not joined receives one ring"):
    withHeardCall: call =>
      val ring = call.beaSocket.await(isRing(call.roomId, call.ada))
      assertEquals(ring("mode").str, "voice")
      assert(!ring.obj.contains("token"))
      call.beaSocket.await(isCall(call.roomId))
      call.beaSocket.quiet()
      call.outsider.quiet()
      call.adaSocket.await(isToken(call.roomId))
      call.adaSocket.never(isRing(call.roomId, call.ada))

  test("decline mints no token and changes nothing"):
    withHeardCall: call =>
      call.beaSocket.await(isRing(call.roomId, call.ada))
      call.beaSocket.send(namedCommand("declineRing", call.roomId))
      call.beaSocket.never(isToken(call.roomId))
      assertEquals(messageKinds(call.port, call.adaCookie, call.roomId), Vector("call_started"))
      assertEquals(roomMode(call.port, call.adaCookie, call.roomId), "voice")

  test("leaving the room view does not end the call"):
    withHeardCall: call =>
      call.adaSocket.send(namedCommand("leave", call.roomId))
      call.adaSocket.close()
      Thread.sleep(500)
      assertEquals(messageKinds(call.port, call.adaCookie, call.roomId), Vector("call_started"))
      assertEquals(roomMode(call.port, call.adaCookie, call.roomId), "voice")

  test("produce consume and dtls are not socket commands"):
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val adaCookie = signIn(port, "ada@example.com")
      val roomId = createRoom(port, adaCookie, "Night Watch")
      val adaSocket = connect(port, adaCookie)
      try
        adaSocket.send(namedCommand("produce", roomId))
        adaSocket.send(namedCommand("consume", roomId))
        adaSocket.send(namedCommand("DTLS", roomId))
        assert(!adaSocket.await(isInvalid).obj.contains("token"))
        assert(!adaSocket.await(isInvalid).obj.contains("token"))
        assert(!adaSocket.await(isInvalid).obj.contains("token"))
        assertEquals(adaSocket.isClosed, false)
        adaSocket.send(joinCommand(roomId))
        val roster = adaSocket.await(rosterOf(roomId, Set(ada)))
        assertEquals(roster("callMode").str, "idle")
      finally adaSocket.close()

  private def isDenied(frame: ujson.Value): Boolean =
    frame("type").str == "error" && frame("error").str == "denied"

  private def isInvalid(frame: ujson.Value): Boolean =
    frame("type").str == "error" && frame("error").str == "invalid"

  private def isMessage(messageId: String)(frame: ujson.Value): Boolean =
    frame("type").str == "message" && frame("id").str == messageId

  private def isRing(roomId: String, authorId: String)(frame: ujson.Value): Boolean =
    frame("type").str == "ring" && frame("roomId").str == roomId && frame("authorId").str == authorId

  private def isCallStarted(roomId: String)(frame: ujson.Value): Boolean =
    frame("type").str == "message" && frame("roomId").str == roomId && frame("kind").str == "call_started"

  private def isCall(roomId: String)(frame: ujson.Value): Boolean =
    frame("type").str == "call" && frame("roomId").str == roomId

  private def isToken(roomId: String)(frame: ujson.Value): Boolean =
    frame("type").str == "token" && frame("roomId").str == roomId

  private def withHeardCall(check: HeardCall => Unit): Unit =
    withServer: (port, _) =>
      val ada = register(port, "ada@example.com", "ada", "Ada")
      val bea = register(port, "bea@example.com", "bea", "Bea")
      register(port, "cyo@example.com", "cyo", "Cyo")
      val adaCookie = signIn(port, "ada@example.com")
      val beaCookie = signIn(port, "bea@example.com")
      val cyoCookie = signIn(port, "cyo@example.com")
      acceptContact(port, adaCookie, beaCookie, bea)
      val roomId = openDirect(port, adaCookie, bea)
      val adaSocket = connect(port, adaCookie)
      val beaSocket = connect(port, beaCookie)
      val outsider = connect(port, cyoCookie)
      val call = new HeardCall(port, ada, roomId, adaCookie, adaSocket, beaSocket, outsider)
      try
        adaSocket.send(joinCommand(roomId))
        adaSocket.await(rosterOf(roomId, Set(ada)))
        adaSocket.send(startVoice(roomId))
        adaSocket.await(isCallStarted(roomId))
        check(call)
      finally
        adaSocket.close()
        beaSocket.close()
        outsider.close()

  private def startVoice(roomId: String): String =
    s"""{"type":"startCall","roomId":"$roomId","mode":"voice"}"""

  private def roomMode(port: Int, session: String, roomId: String): String =
    val response = get(port, "/api/rooms/" + roomId, session)
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("callMode").str

  private def messageKinds(port: Int, session: String, roomId: String): Vector[String] =
    val response = get(port, "/api/rooms/" + roomId + "/messages", session)
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("messages").arr.map(_("kind").str).toVector

  private def get(port: Int, path: String, session: String): HttpResponse[String] =
    send(jsonBuilder(port, session, path).GET().build())

  private def rosterOf(roomId: String, accounts: Set[String])(frame: ujson.Value): Boolean =
    frame("type").str == "roster" &&
      frame("roomId").str == roomId &&
      frame("accounts").arr.map(_.str).toSet == accounts

  private def joinCommand(roomId: String): String =
    namedCommand("join", roomId)

  private def namedCommand(command: String, roomId: String): String =
    s"""{"type":"$command","roomId":"$roomId"}"""

  private def withServer(check: (Int, Path) => Unit): Unit =
    val database = Files.createTempDirectory("vesper").resolve("vesper.sqlite")
    val running = com.worxbend.vesper.App.listen(com.worxbend.vesper.TestKit.callConfig(database).copy(port = 0))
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

  private def openDirect(port: Int, session: String, accountId: String): String =
    val response = postJson(port, session, "/api/rooms/direct", s"""{"accountId":"$accountId"}""")
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def createRoom(port: Int, session: String, name: String): String =
    val response = postJson(port, session, "/api/rooms", s"""{"name":"$name"}""")
    assertEquals(response.statusCode(), 200)
    ujson.read(response.body())("id").str

  private def postMessage(
    port: Int,
    session: String,
    roomId: String,
    body: String,
    clientMessageId: String,
  ): HttpResponse[String] =
    val payload = ujson.write(ujson.Obj("body" -> body, "clientMessageId" -> clientMessageId))
    postJson(port, session, "/api/rooms/" + roomId + "/messages", payload)

  private def refusedHandshake(port: Int, session: Option[String]): HttpResponse[String] =
    try
      val socket = connect(port, session.getOrElse(""))
      try fail("socket upgraded")
      finally socket.close()
    catch
      case failure: ExecutionException => handshakeResponse(failure)

  private def handshakeResponse(failure: ExecutionException): HttpResponse[String] =
    failure.getCause match
      case handshake: WebSocketHandshakeException =>
        handshake.getResponse.asInstanceOf[HttpResponse[String]]
      case other => fail("expected a refused websocket handshake", other)

  private def connect(port: Int, session: String): LiveSocket =
    val frames = new LinkedBlockingQueue[String]
    val closed = new CompletableFuture[Int]
    val listener = new FrameListener(frames, closed)
    val builder = httpClient().newWebSocketBuilder().header("origin", com.worxbend.vesper.TestKit.AllowedOrigin)
    val withCookie =
      if session.isEmpty then builder
      else builder.header("cookie", "vesper_session=" + session)
    val socket = withCookie.buildAsync(URI.create(s"ws://127.0.0.1:$port/ws"), listener).get(5, TimeUnit.SECONDS)
    new LiveSocket(socket, frames, closed)

  private def postJson(port: Int, session: String, path: String, body: String): HttpResponse[String] =
    send(jsonBuilder(port, session, path).POST(HttpRequest.BodyPublishers.ofString(body)).build())

  private def jsonBuilder(port: Int, session: String, path: String): HttpRequest.Builder =
    val builder = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port$path"))
      .timeout(RequestWait)
      .header("content-type", "application/json")
    if session.isEmpty then builder
    else builder.header("cookie", "vesper_session=" + session)

  private def send(request: HttpRequest): HttpResponse[String] =
    httpClient().send(request, HttpResponse.BodyHandlers.ofString())

  private def httpClient(): HttpClient =
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()

  private final class HeardCall(
    val port: Int,
    val ada: String,
    val roomId: String,
    val adaCookie: String,
    val adaSocket: LiveSocket,
    val beaSocket: LiveSocket,
    val outsider: LiveSocket,
  )

  private final class LiveSocket(
    socket: WebSocket,
    frames: LinkedBlockingQueue[String],
    closed: CompletableFuture[Int],
  ):
    def send(json: String): Unit =
      socket.sendText(json, true).get(5, TimeUnit.SECONDS)
      ()

    def await(accept: ujson.Value => Boolean): ujson.Value =
      val deadline = System.nanoTime() + FrameWait.toNanos
      def poll(): ujson.Value =
        val remaining = deadline - System.nanoTime()
        if remaining <= 0 then fail("timed out waiting for a socket frame")
        Option(frames.poll(remaining, TimeUnit.NANOSECONDS)) match
          case None => fail("timed out waiting for a socket frame")
          case Some(text) =>
            val parsed = ujson.read(text)
            if accept(parsed) then parsed
            else if parsed("type").str == "error" then fail("socket error " + text)
            else poll()
      poll()

    def quiet(): Unit =
      Option(frames.poll(QuietWait.toMillis, TimeUnit.MILLISECONDS)) match
        case None => ()
        case Some(text) => fail("unexpected socket frame " + text)

    def never(reject: ujson.Value => Boolean): Unit =
      val deadline = System.nanoTime() + QuietWait.toNanos
      while System.nanoTime() < deadline do
        Option(frames.poll(deadline - System.nanoTime(), TimeUnit.NANOSECONDS)).foreach { text =>
          if reject(ujson.read(text)) then fail("unexpected socket frame " + text)
        }

    def awaitClose(): Int =
      closed.get(5, TimeUnit.SECONDS)

    def isClosed: Boolean =
      closed.isDone

    def close(): Unit =
      if !socket.isOutputClosed then
        try socket.sendClose(WebSocket.NORMAL_CLOSURE, "done").get(2, TimeUnit.SECONDS)
        catch
          case _: java.io.IOException => ()
          case _: ExecutionException => ()

  private final class FrameListener(
    frames: LinkedBlockingQueue[String],
    closed: CompletableFuture[Int],
  ) extends WebSocket.Listener:
    private val partial = new StringBuilder

    override def onOpen(webSocket: WebSocket): Unit =
      webSocket.request(1)

    override def onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage[?] =
      partial.append(data)
      if last then
        frames.add(partial.toString)
        partial.setLength(0)
      webSocket.request(1)
      done()

    override def onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage[?] =
      closed.complete(statusCode)
      done()

    override def onError(webSocket: WebSocket, error: Throwable): Unit =
      closed.completeExceptionally(error)

    private def done(): CompletionStage[?] =
      CompletableFuture.completedFuture(java.lang.Boolean.TRUE)
