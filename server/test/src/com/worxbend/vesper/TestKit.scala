package com.worxbend.vesper

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.WebSocket
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ExecutionException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** Shared helpers for tests that drive a real server over HTTP and WebSocket. */
object TestKit:
  val AllowedOrigin: String = "http://localhost:5173"
  val Password: String = "password12"
  private val RequestWait = Duration.ofSeconds(30)

  val http: HttpClient = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()

  def tempDatabase(): Path =
    Files.createTempDirectory("vesper").resolve("vesper.sqlite")

  def withServer[A](config: AppConfig)(check: Server => A): A =
    val running = App.listen(config.copy(port = 0))
    try check(new Server(running.port, config.database))
    finally running.stop()

  def withServer[A](check: Server => A): A =
    withServer(AppConfig.local(tempDatabase()))(check)

  val ApiKey: String = "test-api-key"
  val ApiSecret: String = "test-api-secret-0123456789abcdef0123"

  /**
   * A config with LiveKit credentials, so calls start. `liveKitApi` is where the
   * server sends RoomService calls; the default is a closed port, which makes
   * LiveKit unreachable and reconcile a no-op.
   */
  def callConfig(
    database: Path = tempDatabase(),
    liveKitApi: String = closedUrl(),
    timing: CallTiming = CallTiming.Default,
  ): AppConfig =
    val local = AppConfig.local(database)
    local.copy(
      liveKit = LiveKitConfig(AppConfig.DefaultLiveKitUrl, liveKitApi, Some(LiveKitCredentials(ApiKey, ApiSecret))),
      callTiming = timing,
    )

  /** An http URL on a port nothing listens on. */
  def closedUrl(): String =
    val socket = new java.net.ServerSocket(0)
    try s"http://127.0.0.1:${socket.getLocalPort}"
    finally socket.close()

  /** A signed-in account: its id and raw session cookie value. */
  final case class Member(id: String, cookie: String)

  final class Server(val port: Int, val database: Path):
    def url(path: String): URI = URI.create(s"http://127.0.0.1:$port$path")

    def request(path: String): HttpRequest.Builder =
      HttpRequest.newBuilder(url(path)).timeout(RequestWait)

    def send(request: HttpRequest): HttpResponse[String] =
      http.send(request, HttpResponse.BodyHandlers.ofString())

    def get(path: String, cookie: String = ""): HttpResponse[String] =
      send(withCookie(request(path), cookie).GET().build())

    /** A JSON POST as the web app sends it: JSON content type and the allowed origin. */
    def post(path: String, body: String, cookie: String = ""): HttpResponse[String] =
      send(
        withCookie(request(path), cookie)
          .header("content-type", "application/json")
          .header("origin", AllowedOrigin)
          .POST(HttpRequest.BodyPublishers.ofString(body))
          .build(),
      )

    def patch(path: String, body: String, cookie: String): HttpResponse[String] =
      sendJson("PATCH", path, body, cookie)

    def put(path: String, body: String, cookie: String): HttpResponse[String] =
      sendJson("PUT", path, body, cookie)

    def delete(path: String, cookie: String): HttpResponse[String] =
      send(withCookie(request(path), cookie).header("origin", AllowedOrigin).DELETE().build())

    /** A raw-body PUT with the given content type, as an upload sends it. */
    def putBytes(path: String, bytes: Array[Byte], contentType: String, cookie: String): HttpResponse[String] =
      send(
        withCookie(request(path), cookie)
          .header("content-type", contentType)
          .header("origin", AllowedOrigin)
          .PUT(HttpRequest.BodyPublishers.ofByteArray(bytes))
          .build(),
      )

    /** Runs statements straight against the server's database, for setup a test cannot reach over HTTP. */
    def execute(statements: String*): Unit =
      TestKit.execute(database, statements*)

    private def sendJson(method: String, path: String, body: String, cookie: String): HttpResponse[String] =
      send(
        withCookie(request(path), cookie)
          .header("content-type", "application/json")
          .header("origin", AllowedOrigin)
          .method(method, HttpRequest.BodyPublishers.ofString(body))
          .build(),
      )

    def register(handle: String): Member =
      val email = handle + "@example.com"
      val created = post(
        "/api/accounts",
        s"""{"email":"$email","password":"$Password","handle":"$handle","displayName":"${handle.capitalize}"}""",
      )
      assert(created.statusCode() == 200, created.body())
      Member(ujson.read(created.body())("id").str, signIn(email))

    def signIn(email: String): String =
      val response = post("/api/session", s"""{"email":"$email","password":"$Password"}""")
      assert(response.statusCode() == 200, response.body())
      cookieValue(response)

    def befriend(left: Member, right: Member): Unit =
      val requested = post("/api/contact-requests", s"""{"accountId":"${right.id}"}""", left.cookie)
      assert(requested.statusCode() == 200, requested.body())
      val requestId = ujson.read(requested.body())("id").str
      val accepted = post(s"/api/contact-requests/$requestId/accept", "", right.cookie)
      assert(accepted.statusCode() == 200, accepted.body())

    def directRoom(left: Member, right: Member): String =
      befriend(left, right)
      val opened = post("/api/rooms/direct", s"""{"accountId":"${right.id}"}""", left.cookie)
      assert(opened.statusCode() == 200, opened.body())
      ujson.read(opened.body())("id").str

    def groupRoom(owner: Member, name: String): String =
      val created = post("/api/rooms", s"""{"name":"$name"}""", owner.cookie)
      assert(created.statusCode() == 200, created.body())
      ujson.read(created.body())("id").str

    def postText(member: Member, roomId: String, body: String): HttpResponse[String] =
      val payload = ujson.write(ujson.Obj("body" -> body, "clientMessageId" -> UUID.randomUUID().toString))
      post(s"/api/rooms/$roomId/messages", payload, member.cookie)

    def messageKinds(member: Member, roomId: String): Vector[String] =
      val page = get(s"/api/rooms/$roomId/messages", member.cookie)
      assert(page.statusCode() == 200, page.body())
      ujson.read(page.body())("messages").arr.map(_("kind").str).toVector.reverse

    def callMode(member: Member, roomId: String): String =
      val room = get(s"/api/rooms/$roomId", member.cookie)
      assert(room.statusCode() == 200, room.body())
      ujson.read(room.body())("callMode").str

    def connect(member: Member, origin: Option[String] = Some(AllowedOrigin)): LiveSocket =
      val frames = new LinkedBlockingQueue[String]
      val closed = new CompletableFuture[Int]
      val builder = http.newWebSocketBuilder().header("cookie", "vesper_session=" + member.cookie)
      val withOrigin = origin.fold(builder)(value => builder.header("origin", value))
      val socket = withOrigin
        .buildAsync(URI.create(s"ws://127.0.0.1:$port/ws"), new FrameListener(frames, closed))
        .get(5, TimeUnit.SECONDS)
      new LiveSocket(socket, frames, closed)

    private def withCookie(builder: HttpRequest.Builder, cookie: String): HttpRequest.Builder =
      if cookie.isEmpty then builder else builder.header("cookie", "vesper_session=" + cookie)

  /** Runs statements, one at a time, against a database file. */
  def execute(database: Path, statements: String*): Unit =
    val connection = java.sql.DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      statement.execute("PRAGMA busy_timeout = 5000")
      statements.foreach(statement.execute)
      statement.close()
    finally connection.close()

  def cookieValue(response: HttpResponse[String]): String =
    val header = response.headers().firstValue("set-cookie").orElseThrow()
    header.substring(header.indexOf('=') + 1).takeWhile(_ != ';')

  final class LiveSocket(socket: WebSocket, frames: LinkedBlockingQueue[String], closed: CompletableFuture[Int]):
    def send(json: String): Unit =
      socket.sendText(json, true).get(5, TimeUnit.SECONDS)
      ()

    /** Waits for the first frame `accept` takes, skipping others. */
    def await(accept: ujson.Value => Boolean, wait: Duration = Duration.ofSeconds(5)): ujson.Value =
      val deadline = System.nanoTime() + wait.toNanos
      def poll(): ujson.Value =
        val remaining = deadline - System.nanoTime()
        Option(if remaining <= 0 then null else frames.poll(remaining, TimeUnit.NANOSECONDS)) match
          case None => throw AssertionError("timed out waiting for a socket frame")
          case Some(text) =>
            val parsed = ujson.read(text)
            if accept(parsed) then parsed else poll()
      poll()

    /** Asserts that no frame `reject` takes arrives within `wait`. */
    def never(reject: ujson.Value => Boolean, wait: Duration = Duration.ofMillis(800)): Unit =
      val deadline = System.nanoTime() + wait.toNanos
      while System.nanoTime() < deadline do
        Option(frames.poll(deadline - System.nanoTime(), TimeUnit.NANOSECONDS)).foreach { text =>
          if reject(ujson.read(text)) then throw AssertionError("unexpected socket frame " + text)
        }

    def awaitClose(): Int =
      closed.get(5, TimeUnit.SECONDS)

    def isClosed: Boolean = closed.isDone

    def close(): Unit =
      if !socket.isOutputClosed then
        try socket.sendClose(WebSocket.NORMAL_CLOSURE, "done").get(2, TimeUnit.SECONDS)
        catch
          case _: java.io.IOException => ()
          case _: ExecutionException => ()
          case _: java.util.concurrent.TimeoutException => ()

  private final class FrameListener(frames: LinkedBlockingQueue[String], closed: CompletableFuture[Int])
      extends WebSocket.Listener:
    private val partial = new StringBuilder

    override def onOpen(webSocket: WebSocket): Unit = webSocket.request(1)

    override def onText(webSocket: WebSocket, data: CharSequence, last: Boolean): CompletionStage[?] =
      partial.append(data)
      if last then
        frames.add(partial.toString)
        partial.setLength(0)
      webSocket.request(1)
      CompletableFuture.completedFuture(null)

    override def onClose(webSocket: WebSocket, statusCode: Int, reason: String): CompletionStage[?] =
      closed.complete(statusCode)
      CompletableFuture.completedFuture(null)

    override def onError(webSocket: WebSocket, error: Throwable): Unit =
      closed.completeExceptionally(error)

  def frameType(kind: String)(frame: ujson.Value): Boolean = frame("type").str == kind

  def isFrame(kind: String, roomId: String)(frame: ujson.Value): Boolean =
    frame("type").str == kind && frame.obj.get("roomId").exists(_.str == roomId)
