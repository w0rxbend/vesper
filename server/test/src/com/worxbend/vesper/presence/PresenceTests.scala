package com.worxbend.vesper.presence

import java.time.Duration

import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

class PresenceTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a contact's first socket shows it online, to contacts only"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      val cyo = server.register("cyo")
      val beaSocket = server.connect(bea)
      val cyoSocket = server.connect(cyo)
      val adaSocket = server.connect(ada)
      try
        val frame = beaSocket.await(isPresence(ada))
        assertEquals(frame("status").str, "online")
        cyoSocket.never(isPresence(ada))
        assertEquals(contactPresence(server, bea, ada), "online")
      finally Seq(adaSocket, beaSocket, cyoSocket).foreach(_.close())

  test("closing the last socket shows offline only after the grace, and a quick reconnect shows nothing"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      val beaSocket = server.connect(bea)
      try
        val first = server.connect(ada)
        beaSocket.await(isPresence(ada))
        first.close()
        val reload = server.connect(ada)
        beaSocket.never(isPresence(ada), Duration.ofMillis(2600))
        assertEquals(contactPresence(server, bea, ada), "online")
        reload.close()
        beaSocket.never(isPresence(ada), Duration.ofMillis(1200))
        val offline = beaSocket.await(isPresence(ada), Duration.ofSeconds(5))
        assertEquals(offline("status").str, "offline")
        assertEquals(contactPresence(server, bea, ada), "offline")
      finally beaSocket.close()

  test("an invisible viewer is left out of the room roster until it shows itself"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      val roomId = server.groupRoom(ada, "Lookout")
      val invited = server.post(s"/api/rooms/$roomId/invites", s"""{"accountId":"${bea.id}"}""", ada.cookie)
      val inviteId = ujson.read(invited.body())("id").str
      assertEquals(server.post(s"/api/invites/$inviteId/accept", "", bea.cookie).statusCode(), 200)
      assertEquals(server.patch("/api/account", """{"status":"invisible"}""", ada.cookie).statusCode(), 200)
      val beaSocket = server.connect(bea)
      val adaSocket = server.connect(ada)
      try
        beaSocket.send(s"""{"type":"join","roomId":"$roomId"}""")
        adaSocket.send(s"""{"type":"join","roomId":"$roomId"}""")
        beaSocket.never(rosterNaming(roomId, ada), Duration.ofMillis(1500))
        assertEquals(server.patch("/api/account", """{"status":"online"}""", ada.cookie).statusCode(), 200)
        beaSocket.await(rosterNaming(roomId, ada))
      finally Seq(adaSocket, beaSocket).foreach(_.close())

  test("idle and dnd are shown as set, and invisible appears offline"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      val beaSocket = server.connect(bea)
      val adaSocket = server.connect(ada)
      try
        beaSocket.await(isPresence(ada))
        assertEquals(server.patch("/api/account", """{"status":"dnd"}""", ada.cookie).statusCode(), 200)
        assertEquals(beaSocket.await(isPresence(ada))("status").str, "dnd")
        assertEquals(contactPresence(server, bea, ada), "dnd")
        assertEquals(server.patch("/api/account", """{"status":"invisible"}""", ada.cookie).statusCode(), 200)
        assertEquals(beaSocket.await(isPresence(ada))("status").str, "offline")
        assertEquals(contactPresence(server, bea, ada), "offline")
        assertEquals(server.patch("/api/account", """{"statusText":"busy"}""", ada.cookie).statusCode(), 200)
        beaSocket.never(isPresence(ada))
      finally Seq(adaSocket, beaSocket).foreach(_.close())

  test("an invisible account connecting sends no online frame"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      assertEquals(server.patch("/api/account", """{"status":"invisible"}""", ada.cookie).statusCode(), 200)
      val beaSocket = server.connect(bea)
      val adaSocket = server.connect(ada)
      try
        beaSocket.never(isPresence(ada), Duration.ofMillis(1000))
        assertEquals(contactPresence(server, bea, ada), "offline")
      finally Seq(adaSocket, beaSocket).foreach(_.close())

  test("privacy.showStatus false makes the account appear offline"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      val beaSocket = server.connect(bea)
      val adaSocket = server.connect(ada)
      try
        beaSocket.await(isPresence(ada))
        val hidden = ujson.Obj("version" -> 0, "settings" -> ujson.Obj("privacy" -> ujson.Obj("showStatus" -> false)))
        assertEquals(server.put("/api/account/settings", hidden.render(), ada.cookie).statusCode(), 200)
        assertEquals(beaSocket.await(isPresence(ada))("status").str, "offline")
        assertEquals(contactPresence(server, bea, ada), "offline")
      finally Seq(adaSocket, beaSocket).foreach(_.close())

  test("contacts list status text, and account bookmarks say whether they are contacts and their direct room"):
    TestKit.withServer: server =>
      val (ada, bea) = contacts(server)
      val cyo = server.register("cyo")
      assertEquals(server.patch("/api/account", """{"statusText":"Reading"}""", bea.cookie).statusCode(), 200)
      assertEquals(server.patch("/api/account", """{"statusText":"Hidden"}""", cyo.cookie).statusCode(), 200)
      val beaSocket = server.connect(bea)
      val cyoSocket = server.connect(cyo)
      try
        val listed = ujson.read(server.get("/api/contacts", ada.cookie).body()).arr
        assertEquals(listed.find(_("id").str == bea.id).map(_("statusText").str), Some("Reading"))
        bookmark(server, ada, bea)
        bookmark(server, ada, cyo)
        val roomId = server.post("/api/rooms/direct", s"""{"accountId":"${bea.id}"}""", ada.cookie)
        val directId = ujson.read(roomId.body())("id").str
        val pins = ujson.read(server.get("/api/bookmarks", ada.cookie).body()).arr.filter(_.obj.contains("accountId"))
        val beaPin = pins.find(_("accountId").str == bea.id).getOrElse(fail("bea not pinned"))
        assertEquals(beaPin("isContact").bool, true)
        assertEquals(beaPin("directRoomId").str, directId)
        assertEquals(beaPin("presence").str, "online")
        assertEquals(beaPin("statusText").str, "Reading")
        val cyoPin = pins.find(_("accountId").str == cyo.id).getOrElse(fail("cyo not pinned"))
        assertEquals(cyoPin("isContact").bool, false)
        assertEquals(cyoPin("directRoomId"), ujson.Null)
        assertEquals(cyoPin("presence").str, "offline")
        assertEquals(cyoPin("statusText"), ujson.Null)
        assertEquals(cyoPin("avatarUrl"), ujson.Null)
      finally Seq(beaSocket, cyoSocket).foreach(_.close())

  private def contacts(server: Server): (Member, Member) =
    val ada = server.register("ada")
    val bea = server.register("bea")
    server.befriend(ada, bea)
    (ada, bea)

  private def bookmark(server: Server, owner: Member, target: Member): Unit =
    val pinned = server.post("/api/bookmarks", s"""{"accountId":"${target.id}"}""", owner.cookie)
    assertEquals(pinned.statusCode(), 200, pinned.body())

  private def contactPresence(server: Server, viewer: Member, target: Member): String =
    val listed = ujson.read(server.get("/api/contacts", viewer.cookie).body()).arr
    listed.find(_("id").str == target.id).map(_("presence").str).getOrElse(fail("not a contact"))

  private def isPresence(target: Member)(frame: ujson.Value): Boolean =
    frame("type").str == "presence" && frame("accountId").str == target.id

  private def rosterNaming(roomId: String, member: Member)(frame: ujson.Value): Boolean =
    frame("type").str == "roster" && frame("roomId").str == roomId && frame("accounts").arr.exists(_.str == member.id)
