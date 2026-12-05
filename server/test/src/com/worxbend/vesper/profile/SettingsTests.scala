package com.worxbend.vesper.profile

import com.worxbend.vesper.TestKit

class SettingsTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a new account reads version 0 and the full default document"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val read = server.get("/api/account/settings", ada.cookie)
      assertEquals(read.statusCode(), 200)
      val body = ujson.read(read.body())
      assertEquals(body("version").num, 0.0)
      assertEquals(body("settings")("appearance")("theme").str, "night-glass")
      assertEquals(body("settings")("appearance")("fontScale").num, 1.0)
      assertEquals(body("settings")("calls")("joinCameraOff").bool, true)
      assertEquals(body("settings")("privacy")("showStatus").bool, true)
      assertEquals(body("settings")("rooms")("pinned").arr.length, 0)

  test("a write at the current version stores the document, drops unknown keys and bumps the version"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = java.util.UUID.randomUUID().toString
      val document = ujson.Obj(
        "appearance" -> ujson.Obj("theme" -> "daylight", "fontScale" -> 1.25, "glow" -> "max"),
        "rooms" -> ujson.Obj("pinned" -> ujson.Arr(roomId, roomId)),
        "secret" -> ujson.Obj("x" -> 1),
      )
      val written = put(server, ada.cookie, 0, document)
      assertEquals(written.statusCode(), 200, written.body())
      val body = ujson.read(written.body())
      assertEquals(body("version").num, 1.0)
      assertEquals(body("settings")("appearance")("theme").str, "daylight")
      assertEquals(body("settings")("appearance").obj.contains("glow"), false)
      assertEquals(body("settings").obj.contains("secret"), false)
      assertEquals(body("settings")("appearance")("density").str, "cozy")
      assertEquals(body("settings")("rooms")("pinned").arr.map(_.str).toVector, Vector(roomId))
      assertEquals(ujson.read(server.get("/api/account/settings", ada.cookie).body()), body)

  test("a stale version is 409 and carries the current version and document"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val first = ujson.Obj("appearance" -> ujson.Obj("density" -> "compact"))
      assertEquals(put(server, ada.cookie, 0, first).statusCode(), 200)
      val stale = put(server, ada.cookie, 0, ujson.Obj("appearance" -> ujson.Obj("density" -> "cozy")))
      assertEquals(stale.statusCode(), 409)
      val body = ujson.read(stale.body())
      assertEquals(body("error").str, "conflict")
      assertEquals(body("version").num, 1.0)
      assertEquals(body("settings")("appearance")("density").str, "compact")
      assertEquals(put(server, ada.cookie, 1, ujson.Obj()).statusCode(), 200)

  test("bad values are 400 and name the field; nothing is stored"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val fiftyOneRooms = ujson.Arr.from((1 to 51).map(_ => java.util.UUID.randomUUID().toString))
      val cases = Seq(
        ujson.Obj("appearance" -> ujson.Obj("theme" -> "neon")) -> "settings.appearance.theme",
        ujson.Obj("appearance" -> ujson.Obj("fontScale" -> 2)) -> "settings.appearance.fontScale",
        ujson.Obj("notifications" -> ujson.Obj("sounds" -> "yes")) -> "settings.notifications.sounds",
        ujson.Obj("privacy" -> "hidden") -> "settings.privacy",
        ujson.Obj("rooms" -> ujson.Obj("pinned" -> ujson.Arr("not-a-room"))) -> "settings.rooms.pinned",
        ujson.Obj("rooms" -> ujson.Obj("pinned" -> fiftyOneRooms)) -> "settings.rooms.pinned",
      )
      for (document, field) <- cases do
        val refused = put(server, ada.cookie, 0, document)
        assertEquals(refused.statusCode(), 400, document.render())
        assert(ujson.read(refused.body())("message").str.startsWith(field), refused.body())
      assertEquals(ujson.read(server.get("/api/account/settings", ada.cookie).body())("version").num, 0.0)

  test("a document over 8 KiB, a missing settings field and a bad version are refused"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val padded = ujson.Obj("padding" -> ("x" * (9 * 1024)))
      assertEquals(put(server, ada.cookie, 0, padded).statusCode(), 400)
      assertEquals(server.put("/api/account/settings", """{"version":0}""", ada.cookie).statusCode(), 400)
      for body <- Seq("""{"version":-1,"settings":{}}""", """{"version":0.5,"settings":{}}""") do
        assertEquals(server.put("/api/account/settings", body, ada.cookie).statusCode(), 400, body)

  test("a stored change tells every socket of the account the new version"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val adaSocket = server.connect(ada)
      val beaSocket = server.connect(bea)
      try
        assertEquals(put(server, ada.cookie, 0, ujson.Obj()).statusCode(), 200)
        assertEquals(adaSocket.await(TestKit.frameType("settings"))("version").num, 1.0)
        beaSocket.never(TestKit.frameType("settings"))
      finally
        adaSocket.close()
        beaSocket.close()

  private def put(server: TestKit.Server, cookie: String, version: Int, document: ujson.Value) =
    server.put("/api/account/settings", ujson.Obj("version" -> version, "settings" -> document).render(), cookie)
