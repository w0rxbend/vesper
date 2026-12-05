package com.worxbend.vesper.room

import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

class InviteDeclineTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("GET /api/invites names the room and the inviter"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val inviteId = invite(server, ada, bea, roomId)
      val listed = inviteItem(server, bea, inviteId).getOrElse(fail("invite not listed"))
      assertEquals(listed("roomName").str, "Night Watch")
      assertEquals(listed("inviter")("id").str, ada.id)
      assertEquals(listed("inviter")("handle").str, "ada")
      assertEquals(listed("inviter")("displayName").str, "Ada")
      assertEquals(listed("inviter")("avatarUrl"), ujson.Null)
      assertEquals(listed("status").str, "pending")

  test("the invitee declines: it leaves the invitee's list and the inviter sees it declined"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val inviteId = invite(server, ada, bea, roomId)
      val declined = server.post(s"/api/invites/$inviteId/decline", "", bea.cookie)
      assertEquals(declined.statusCode(), 204, declined.body())
      assertEquals(inviteItem(server, bea, inviteId), None)
      assertEquals(inviteItem(server, ada, inviteId).map(_("status").str), Some("declined"))
      assertEquals(server.post(s"/api/invites/$inviteId/accept", "", bea.cookie).statusCode(), 400)
      assertEquals(server.get(s"/api/rooms/$roomId", bea.cookie).statusCode(), 403)

  test("declining twice is still 204"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val inviteId = invite(server, ada, bea, roomId)
      assertEquals(server.post(s"/api/invites/$inviteId/decline", "", bea.cookie).statusCode(), 204)
      assertEquals(server.post(s"/api/invites/$inviteId/decline", "", bea.cookie).statusCode(), 204)

  test("only the invitee may decline"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val cyo = server.register("cyo")
      val inviteId = invite(server, ada, bea, roomId)
      assertEquals(server.post(s"/api/invites/$inviteId/decline", "", ada.cookie).statusCode(), 403)
      assertEquals(server.post(s"/api/invites/$inviteId/decline", "", cyo.cookie).statusCode(), 403)
      val unknown = server.post(s"/api/invites/${java.util.UUID.randomUUID()}/decline", "", bea.cookie)
      assertEquals(unknown.statusCode(), 403)
      assertEquals(inviteItem(server, bea, inviteId).map(_("status").str), Some("pending"))

  test("an accepted invite cannot be declined"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val inviteId = invite(server, ada, bea, roomId)
      assertEquals(server.post(s"/api/invites/$inviteId/accept", "", bea.cookie).statusCode(), 200)
      assertEquals(server.post(s"/api/invites/$inviteId/decline", "", bea.cookie).statusCode(), 400)

  test("inviting again after a decline creates a new invite"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val first = invite(server, ada, bea, roomId)
      assertEquals(server.post(s"/api/invites/$first/decline", "", bea.cookie).statusCode(), 204)
      val second = invite(server, ada, bea, roomId)
      assertNotEquals(second, first)
      assertEquals(inviteItem(server, bea, second).map(_("status").str), Some("pending"))

  test("the invitee hears the invite and the inviter hears the decline"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = invitedPair(server)
      val adaSocket = server.connect(ada)
      val beaSocket = server.connect(bea)
      try
        val inviteId = invite(server, ada, bea, roomId)
        val invited = beaSocket.await(TestKit.isFrame("invite", roomId))
        assertEquals(invited("inviteId").str, inviteId)
        assertEquals(invited("roomName").str, "Night Watch")
        assertEquals(invited("inviterId").str, ada.id)
        adaSocket.never(TestKit.frameType("invite"))
        assertEquals(server.post(s"/api/invites/$inviteId/decline", "", bea.cookie).statusCode(), 204)
        val declined = adaSocket.await(TestKit.isFrame("inviteDeclined", roomId))
        assertEquals(declined("inviteId").str, inviteId)
        beaSocket.never(TestKit.frameType("inviteDeclined"))
      finally
        adaSocket.close()
        beaSocket.close()

  test("an invites table from before declines existed is rebuilt and keeps its rows"):
    val database = TestKit.tempDatabase()
    val config = com.worxbend.vesper.AppConfig.local(database)
    val inviteId = TestKit.withServer(config): server =>
      val (ada, bea, roomId) = invitedPair(server)
      invite(server, ada, bea, roomId)
    TestKit.execute(database, LegacyInvites*)
    TestKit.withServer(config): server =>
      val bea = Member("", server.signIn("bea@example.com"))
      assertEquals(inviteItem(server, bea, inviteId).map(_("status").str), Some("pending"))
      assertEquals(server.post(s"/api/invites/$inviteId/decline", "", bea.cookie).statusCode(), 204)
      val ada = Member("", server.signIn("ada@example.com"))
      assertEquals(inviteItem(server, ada, inviteId).map(_("status").str), Some("declined"))

  // The round 1 invites table: its CHECK has no 'declined'.
  private val LegacyInvites: Seq[String] = Seq(
    "CREATE TABLE invites_old (id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "from_id TEXT NOT NULL REFERENCES accounts(id), to_id TEXT NOT NULL REFERENCES accounts(id), " +
      "status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'revoked')))",
    "INSERT INTO invites_old SELECT * FROM invites",
    "DROP TABLE invites",
    "ALTER TABLE invites_old RENAME TO invites",
  )

  private def invitedPair(server: Server): (Member, Member, String) =
    val ada = server.register("ada")
    val bea = server.register("bea")
    server.befriend(ada, bea)
    (ada, bea, server.groupRoom(ada, "Night Watch"))

  private def invite(server: Server, from: Member, to: Member, roomId: String): String =
    val invited = server.post(s"/api/rooms/$roomId/invites", s"""{"accountId":"${to.id}"}""", from.cookie)
    assertEquals(invited.statusCode(), 200, invited.body())
    ujson.read(invited.body())("id").str

  private def inviteItem(server: Server, member: Member, inviteId: String): Option[ujson.Value] =
    val listed = server.get("/api/invites", member.cookie)
    assertEquals(listed.statusCode(), 200, listed.body())
    ujson.read(listed.body()).arr.find(_("id").str == inviteId)
