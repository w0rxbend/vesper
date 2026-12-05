package com.worxbend.vesper.call

import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration

import com.auth0.jwt.JWT
import com.auth0.jwt.algorithms.Algorithm

import com.worxbend.vesper.CallTiming
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

import scala.concurrent.duration.Duration as ScalaDuration
import scala.concurrent.duration.DurationInt
import scala.jdk.CollectionConverters.*

class CallTests extends munit.FunSuite:
  override val munitTimeout: ScalaDuration = ScalaDuration(120, "s")

  private val QuickRing = CallTiming(ringTimeout = 1.second, reconcileEvery = 300.millis)
  // A sweep that never runs inside a test, so only the ring timer can decide.
  private val RingOnly = CallTiming(ringTimeout = 1.second, reconcileEvery = 1.hour)

  // ---- start and join -------------------------------------------------------

  test("the starter gets a token at once and only the other member is rung"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val adaSocket = server.connect(pair.ada)
      val beaSocket = server.connect(pair.bea)
      try
        val started = startCall(server, pair.ada, pair.roomId, "voice")
        assertEquals(started.statusCode(), 200, started.body())
        val body = ujson.read(started.body())
        assertEquals(body("started").bool, true)
        assertEquals(body("mode").str, "voice")
        assertEquals(body("url").str, "ws://127.0.0.1:7880")
        val ring = beaSocket.await(TestKit.isFrame("ring", pair.roomId))
        assertEquals(ring("authorId").str, pair.ada.id)
        assertEquals(ring("mode").str, "voice")
        adaSocket.never(TestKit.frameType("ring"))
        assertEquals(server.callMode(pair.ada, pair.roomId), "voice")
        assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started"))
      finally
        adaSocket.close()
        beaSocket.close()

  test("a second start returns a token for the running call and writes no second row"):
    withPair(TestKit.callConfig()): (server, pair) =>
      assertEquals(startCall(server, pair.ada, pair.roomId, "video").statusCode(), 200)
      val again = startCall(server, pair.bea, pair.roomId, "voice")
      assertEquals(again.statusCode(), 200, again.body())
      val body = ujson.read(again.body())
      assertEquals(body("started").bool, false)
      assertEquals(body("mode").str, "video")
      assertEquals(server.callMode(pair.ada, pair.roomId), "video")
      assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started"))

  test("a socket startCall answers with a token frame"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val adaSocket = server.connect(pair.ada)
      try
        adaSocket.send(s"""{"type":"startCall","roomId":"${pair.roomId}","mode":"voice"}""")
        val token = adaSocket.await(TestKit.isFrame("token", pair.roomId))
        assertEquals(token("mode").str, "voice")
        assertEquals(token("url").str, "ws://127.0.0.1:7880")
        assert(token("token").str.startsWith("eyJ"))
      finally adaSocket.close()

  test("joining a running call gives a token and joining an idle room is 409"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val idle = server.post(s"/api/rooms/${pair.roomId}/call/token", "", pair.bea.cookie)
      assertEquals(idle.statusCode(), 409)
      assertEquals(ujson.read(idle.body())("error").str, "idle")
      startCall(server, pair.ada, pair.roomId, "voice")
      val joined = server.post(s"/api/rooms/${pair.roomId}/call/token", "", pair.bea.cookie)
      assertEquals(joined.statusCode(), 200, joined.body())
      assertEquals(ujson.read(joined.body())("mode").str, "voice")
      assert(!ujson.read(joined.body()).obj.contains("started"))

  test("a non-member can neither start nor join and gets no token"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val outsider = server.register("cyo")
      val start = startCall(server, outsider, pair.roomId, "voice")
      assertEquals(start.statusCode(), 403)
      assert(!start.body().contains("token"))
      startCall(server, pair.ada, pair.roomId, "voice")
      val join = server.post(s"/api/rooms/${pair.roomId}/call/token", "", outsider.cookie)
      assertEquals(join.statusCode(), 403)
      assert(!join.body().contains("eyJ"))

  test("calls are 503 without LiveKit credentials and the log still works"):
    withPair(com.worxbend.vesper.AppConfig.local(TestKit.tempDatabase())): (server, pair) =>
      val start = startCall(server, pair.ada, pair.roomId, "voice")
      assertEquals(start.statusCode(), 503)
      assertEquals(ujson.read(start.body())("error").str, "unavailable")
      assertEquals(server.postText(pair.ada, pair.roomId, "still here").statusCode(), 200)
      assertEquals(server.callMode(pair.ada, pair.roomId), "idle")

  test("a bad mode is 400"):
    withPair(TestKit.callConfig()): (server, pair) =>
      assertEquals(startCall(server, pair.ada, pair.roomId, "screen").statusCode(), 400)

  // ---- token contents -------------------------------------------------------

  test("the token carries identity, name, room, the call grants, sources and a 10 minute ttl"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val body = ujson.read(startCall(server, pair.ada, pair.roomId, "voice").body())
      val decoded = JWT.require(Algorithm.HMAC256(TestKit.ApiSecret)).build().verify(body("token").str)
      assertEquals(decoded.getIssuer, TestKit.ApiKey)
      assertEquals(decoded.getSubject, pair.ada.id)
      assertEquals(decoded.getClaim("name").asString(), "Ada")
      val video = decoded.getClaim("video").asMap().asScala
      assertEquals(video.get("room").map(_.toString), Some(pair.roomId))
      assertEquals(video.get("roomJoin").map(_.toString), Some("true"))
      assertEquals(video.get("canPublish").map(_.toString), Some("true"))
      assertEquals(video.get("canSubscribe").map(_.toString), Some("true"))
      assertEquals(video.get("canPublishData").map(_.toString), Some("true"))
      val sources = video("canPublishSources").asInstanceOf[java.util.List[?]].asScala.map(_.toString).toSet
      assertEquals(sources, Set("microphone", "camera", "screen_share", "screen_share_audio"))
      assertEquals(video.get("roomAdmin"), None)
      assertEquals(video.get("roomCreate"), None)
      assertEquals(video.get("canUpdateOwnMetadata"), None)
      val remaining = decoded.getExpiresAt.getTime - System.currentTimeMillis()
      assert(remaining <= JoinTokens.LifetimeMillis, remaining.toString)
      assert(remaining > JoinTokens.LifetimeMillis - 60000L, remaining.toString)

  test("the token is rejected by a different secret"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val token = ujson.read(startCall(server, pair.ada, pair.roomId, "voice").body())("token").str
      intercept[com.auth0.jwt.exceptions.SignatureVerificationException]:
        JWT.require(Algorithm.HMAC256("another-secret-0123456789abcdef0123")).build().verify(token)

  // ---- webhook verification -------------------------------------------------

  test("a webhook signed with the API secret is accepted"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val response = hook(server, Webhooks.finished(pair.roomId))
      assertEquals(response.statusCode(), 200)

  test("a webhook without a signature, with the wrong secret, or with a changed body is 401"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val body = Webhooks.finished(pair.roomId)
      assertEquals(sendHook(server, body, None).statusCode(), 401)
      val wrongSecret = Webhooks.signature(body, TestKit.ApiKey, "wrong-secret-0123456789abcdef01234")
      assertEquals(sendHook(server, body, Some(wrongSecret)).statusCode(), 401)
      val wrongKey = Webhooks.signature(body, "other-key", TestKit.ApiSecret)
      assertEquals(sendHook(server, body, Some(wrongKey)).statusCode(), 401)
      val signed = Webhooks.signature(body, TestKit.ApiKey, TestKit.ApiSecret)
      assertEquals(sendHook(server, body.replace("room_finished", "room_started"), Some(signed)).statusCode(), 401)

  test("an unverified participant_left does not end the call"):
    withPair(TestKit.callConfig()): (server, pair) =>
      startCall(server, pair.ada, pair.roomId, "voice")
      assertEquals(hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada")).statusCode(), 200)
      val forged = Webhooks.left(pair.roomId, pair.ada.id, "PA_ada")
      val signature = Webhooks.signature(forged, TestKit.ApiKey, "forged-secret-0123456789abcdef0123")
      assertEquals(sendHook(server, forged, Some(signature)).statusCode(), 401)
      Thread.sleep(300)
      assertEquals(server.callMode(pair.ada, pair.roomId), "voice")

  test("webhooks are refused when no LiveKit credentials are configured"):
    withPair(com.worxbend.vesper.AppConfig.local(TestKit.tempDatabase())): (server, pair) =>
      val body = Webhooks.finished(pair.roomId)
      val response = sendHook(server, body, Some(Webhooks.signature(body, TestKit.ApiKey, TestKit.ApiSecret)))
      assertNotEquals(response.statusCode(), 200)

  // ---- presence and the end of a call --------------------------------------

  test("join then leave pushes the participants and ends the call exactly once"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val beaSocket = server.connect(pair.bea)
      try
        startCall(server, pair.ada, pair.roomId, "voice")
        hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada"))
        val call = beaSocket.await(frame => TestKit.isFrame("call", pair.roomId)(frame) && participants(frame) == Vector(pair.ada.id))
        assertEquals(call("mode").str, "voice")
        val room = ujson.read(server.get(s"/api/rooms/${pair.roomId}", pair.bea.cookie).body())
        assertEquals(room("call")("participants").arr.map(_.str).toVector, Vector(pair.ada.id))
        hook(server, Webhooks.joined(pair.roomId, pair.bea.id, "PA_bea"))
        hook(server, Webhooks.left(pair.roomId, pair.ada.id, "PA_ada"))
        assertEquals(server.callMode(pair.ada, pair.roomId), "voice")
        hook(server, Webhooks.left(pair.roomId, pair.bea.id, "PA_bea"))
        beaSocket.await(TestKit.isFrame("callEnded", pair.roomId))
        awaitKinds(server, pair, Vector("call_started", "call_ended"))
        assertEquals(server.callMode(pair.ada, pair.roomId), "idle")
      finally beaSocket.close()

  test("duplicate and out-of-order webhooks still end the call exactly once"):
    withPair(TestKit.callConfig()): (server, pair) =>
      startCall(server, pair.ada, pair.roomId, "video")
      val joined = Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada")
      val left = Webhooks.left(pair.roomId, pair.ada.id, "PA_ada")
      // A leave for a connection the server never saw join is remembered, so its late join is ignored.
      hook(server, Webhooks.left(pair.roomId, pair.bea.id, "PA_bea_old"))
      hook(server, Webhooks.joined(pair.roomId, pair.bea.id, "PA_bea_old"))
      hook(server, joined)
      hook(server, joined)
      hook(server, left)
      hook(server, left)
      hook(server, joined)
      hook(server, Webhooks.finished(pair.roomId))
      awaitKinds(server, pair, Vector("call_started", "call_ended"))
      Thread.sleep(500)
      assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started", "call_ended"))
      assertEquals(server.callMode(pair.ada, pair.roomId), "idle")

  test("racing ends of one call write one call_ended row, and a stale end leaves the next call alone"):
    withPair(TestKit.callConfig()): (server, pair) =>
      startCall(server, pair.ada, pair.roomId, "voice")
      val store = com.worxbend.vesper.Store.open(server.database, 2)
      try
        val calls = callsOn(store)
        val room = com.worxbend.vesper.room.RoomId(pair.roomId)
        val firstCall = currentCallId(store, pair.roomId)
        val pool = java.util.concurrent.Executors.newFixedThreadPool(8)
        try
          val ends = (1 to 8).map(_ => pool.submit(() => calls.end(room, firstCall).isDefined))
          assertEquals(ends.count(_.get(10, java.util.concurrent.TimeUnit.SECONDS)), 1)
        finally pool.shutdown()
        assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started", "call_ended"))
        startCall(server, pair.bea, pair.roomId, "video")
        assertEquals(calls.end(room, firstCall), None)
        assertEquals(server.callMode(pair.ada, pair.roomId), "video")
        assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started", "call_ended", "call_started"))
      finally store.close()

  test("room_finished ends a joined call once and a second call can start after"):
    withPair(TestKit.callConfig()): (server, pair) =>
      startCall(server, pair.ada, pair.roomId, "voice")
      hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_1"))
      hook(server, Webhooks.finished(pair.roomId))
      hook(server, Webhooks.finished(pair.roomId))
      awaitKinds(server, pair, Vector("call_started", "call_ended"))
      val second = ujson.read(startCall(server, pair.bea, pair.roomId, "voice").body())
      assertEquals(second("started").bool, true)
      // The first call's late webhooks must not touch the second call.
      hook(server, Webhooks.left(pair.roomId, pair.ada.id, "PA_1"))
      Thread.sleep(300)
      assertEquals(server.callMode(pair.ada, pair.roomId), "voice")
      assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started", "call_ended", "call_started"))

  test("webhooks for unknown rooms and non-members are ignored"):
    withPair(TestKit.callConfig()): (server, pair) =>
      val outsider = server.register("cyo")
      startCall(server, pair.ada, pair.roomId, "voice")
      assertEquals(hook(server, Webhooks.joined("not-a-room", pair.ada.id, "PA_x")).statusCode(), 200)
      assertEquals(hook(server, Webhooks.joined(pair.roomId, outsider.id, "PA_cyo")).statusCode(), 200)
      hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada"))
      Thread.sleep(300)
      val room = ujson.read(server.get(s"/api/rooms/${pair.roomId}", pair.ada.cookie).body())
      assertEquals(room("call")("participants").arr.map(_.str).toVector, Vector(pair.ada.id))

  test("a call nobody joins ends at the ring timeout"):
    withPair(TestKit.callConfig(timing = QuickRing)): (server, pair) =>
      val adaSocket = server.connect(pair.ada)
      try
        startCall(server, pair.ada, pair.roomId, "voice")
        adaSocket.await(TestKit.isFrame("callEnded", pair.roomId), Duration.ofSeconds(10))
        awaitKinds(server, pair, Vector("call_started", "call_ended"))
        assertEquals(server.callMode(pair.ada, pair.roomId), "idle")
      finally adaSocket.close()

  test("the ring timeout keeps a call that LiveKit shows someone in"):
    withLiveKit: liveKit =>
      withPair(TestKit.callConfig(liveKitApi = liveKit.url, timing = RingOnly)): (server, pair) =>
        startCall(server, pair.ada, pair.roomId, "voice")
        // The participant_joined webhook was lost, but LiveKit has the member in the room.
        liveKit.occupy(pair.roomId, pair.ada.id -> "PA_ada")
        Thread.sleep(2500)
        assertEquals(server.callMode(pair.ada, pair.roomId), "voice")
        val room = ujson.read(server.get(s"/api/rooms/${pair.roomId}", pair.ada.cookie).body())
        assertEquals(room("call")("participants").arr.map(_.str).toVector, Vector(pair.ada.id))

  // ---- reconcile ------------------------------------------------------------

  test("reconcile ends a joined call that LiveKit does not have"):
    withLiveKit: liveKit =>
      withPair(TestKit.callConfig(liveKitApi = liveKit.url, timing = QuickRing)): (server, pair) =>
        startCall(server, pair.ada, pair.roomId, "voice")
        hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada"))
        // The participant_left webhook is lost and LiveKit has no such room.
        awaitKinds(server, pair, Vector("call_started", "call_ended"), Duration.ofSeconds(10))
        assert(liveKit.listRoomsCalls.get() > 0)
        assertEquals(server.callMode(pair.ada, pair.roomId), "idle")

  test("a reconcile that sees a lagging participant count keeps the participants, so the last leave ends the call"):
    withLiveKit: liveKit =>
      val slowRing = CallTiming(ringTimeout = 30.seconds, reconcileEvery = 300.millis)
      withPair(TestKit.callConfig(liveKitApi = liveKit.url, timing = slowRing)): (server, pair) =>
        startCall(server, pair.ada, pair.roomId, "voice")
        liveKit.lagParticipantCount = true
        liveKit.occupy(pair.roomId, pair.ada.id -> "PA_ada", pair.bea.id -> "PA_bea")
        hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada"))
        hook(server, Webhooks.joined(pair.roomId, pair.bea.id, "PA_bea"))
        Thread.sleep(1000) // several sweeps run while listRooms reports zero participants
        val room = ujson.read(server.get(s"/api/rooms/${pair.roomId}", pair.ada.cookie).body())
        assertEquals(room("call")("participants").arr.map(_.str).toVector.sorted, Vector(pair.ada.id, pair.bea.id).sorted)
        liveKit.vacate(pair.roomId)
        hook(server, Webhooks.left(pair.roomId, pair.ada.id, "PA_ada"))
        hook(server, Webhooks.left(pair.roomId, pair.bea.id, "PA_bea"))
        awaitKinds(server, pair, Vector("call_started", "call_ended"), Duration.ofSeconds(3))

  test("reconcile does not end a call when LiveKit is unreachable"):
    withPair(TestKit.callConfig(timing = QuickRing)): (server, pair) =>
      startCall(server, pair.ada, pair.roomId, "voice")
      hook(server, Webhooks.joined(pair.roomId, pair.ada.id, "PA_ada"))
      Thread.sleep(2500)
      assertEquals(server.callMode(pair.ada, pair.roomId), "voice")
      assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started"))

  test("at startup reconcile ends a call LiveKit lacks, once, and keeps it when LiveKit is down"):
    val database = TestKit.tempDatabase()
    val pair = TestKit.withServer(TestKit.callConfig(database)): server =>
      val pair = openPair(server)
      startCall(server, pair.ada, pair.roomId, "voice")
      pair
    // Restart while LiveKit is unreachable: the call must stay up.
    TestKit.withServer(TestKit.callConfig(database, timing = QuickRing)): server =>
      Thread.sleep(1500)
      assertEquals(server.callMode(pair.ada, pair.roomId), "voice")
    // Restart with LiveKit up and without the room: the call ends exactly once.
    withLiveKit: liveKit =>
      TestKit.withServer(TestKit.callConfig(database, liveKit.url, QuickRing)): server =>
        awaitKinds(server, pair, Vector("call_started", "call_ended"), Duration.ofSeconds(10))
      TestKit.withServer(TestKit.callConfig(database, liveKit.url, QuickRing)): server =>
        Thread.sleep(1000)
        assertEquals(server.messageKinds(pair.ada, pair.roomId), Vector("call_started", "call_ended"))
        assertEquals(server.callMode(pair.ada, pair.roomId), "idle")

  test("at startup reconcile adopts the participants LiveKit reports"):
    val database = TestKit.tempDatabase()
    val pair = TestKit.withServer(TestKit.callConfig(database)): server =>
      val pair = openPair(server)
      startCall(server, pair.ada, pair.roomId, "video")
      pair
    withLiveKit: liveKit =>
      liveKit.occupy(pair.roomId, pair.bea.id -> "PA_bea")
      TestKit.withServer(TestKit.callConfig(database, liveKit.url, QuickRing)): server =>
        Thread.sleep(1500)
        val room = ujson.read(server.get(s"/api/rooms/${pair.roomId}", pair.ada.cookie).body())
        assertEquals(room("call")("mode").str, "video")
        assertEquals(room("call")("participants").arr.map(_.str).toVector, Vector(pair.bea.id))

  // ---- helpers --------------------------------------------------------------

  private final case class Pair(ada: Member, bea: Member, roomId: String)

  private def callsOn(store: com.worxbend.vesper.Store): Calls =
    val search = new com.worxbend.vesper.account.AccountSearch(store)
    val rooms = new com.worxbend.vesper.room.Rooms(store, search, new com.worxbend.vesper.contact.Contacts(store, search))
    val messages = new com.worxbend.vesper.message.Messages(store, rooms, _ => ())
    new Calls(store, rooms, messages, new JoinTokens(None), "ws://127.0.0.1:7880", _ => ())

  private def currentCallId(store: com.worxbend.vesper.Store, roomId: String): String =
    store.read { sql =>
      sql.query(
        "SELECT call_id FROM rooms WHERE id = ?",
        statement => statement.setString(1, roomId),
        rows =>
          assert(rows.next())
          rows.getString(1),
      )
    }

  private def withPair(config: com.worxbend.vesper.AppConfig)(check: (Server, Pair) => Unit): Unit =
    TestKit.withServer(config)(server => check(server, openPair(server)))

  private def openPair(server: Server): Pair =
    val ada = server.register("ada")
    val bea = server.register("bea")
    Pair(ada, bea, server.directRoom(ada, bea))

  private def withLiveKit[A](check: FakeLiveKit => A): A =
    val liveKit = new FakeLiveKit
    try check(liveKit)
    finally liveKit.close()

  private def startCall(server: Server, member: Member, roomId: String, mode: String): HttpResponse[String] =
    server.post(s"/api/rooms/$roomId/call", s"""{"mode":"$mode"}""", member.cookie)

  private def hook(server: Server, body: String): HttpResponse[String] =
    sendHook(server, body, Some(Webhooks.signature(body, TestKit.ApiKey, TestKit.ApiSecret)))

  private def sendHook(server: Server, body: String, authorization: Option[String]): HttpResponse[String] =
    val request = server
      .request("/api/livekit/webhook")
      .header("content-type", "application/webhook+json")
      .POST(HttpRequest.BodyPublishers.ofString(body))
    server.send(authorization.fold(request)(value => request.header("authorization", value)).build())

  private def participants(frame: ujson.Value): Vector[String] =
    frame("participants").arr.map(_.str).toVector

  private def awaitKinds(server: Server, pair: Pair, expected: Vector[String], wait: Duration = Duration.ofSeconds(5)): Unit =
    val deadline = System.nanoTime() + wait.toNanos
    while server.messageKinds(pair.ada, pair.roomId) != expected && System.nanoTime() < deadline do Thread.sleep(50)
    assertEquals(server.messageKinds(pair.ada, pair.roomId), expected)
