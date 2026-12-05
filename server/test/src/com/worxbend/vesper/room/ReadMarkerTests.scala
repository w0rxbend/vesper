package com.worxbend.vesper.room

import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

class ReadMarkerTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a new room counts the other member's messages as unread and none of the caller's own"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      postAll(server, bea, roomId, 3)
      postAll(server, ada, roomId, 2)
      val listed = roomItem(server, ada, roomId)
      assertEquals(listed("unreadCount").num.toInt, 3)
      assertEquals(listed("lastReadMessageId"), ujson.Null)
      assertEquals(roomItem(server, bea, roomId)("unreadCount").num.toInt, 2)

  test("marking a message read counts only the messages after it"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, bea, roomId, 4)
      val marked = markRead(server, ada, roomId, ids(1))
      assertEquals(marked.statusCode(), 204, marked.body())
      val listed = roomItem(server, ada, roomId)
      assertEquals(listed("unreadCount").num.toInt, 2)
      assertEquals(listed("lastReadMessageId").str, ids(1))

  test("the marker only moves forward; an older message is ignored and still answers 204"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, bea, roomId, 3)
      assertEquals(markRead(server, ada, roomId, ids(2)).statusCode(), 204)
      val older = markRead(server, ada, roomId, ids(0))
      assertEquals(older.statusCode(), 204)
      val listed = roomItem(server, ada, roomId)
      assertEquals(listed("lastReadMessageId").str, ids(2))
      assertEquals(listed("unreadCount").num.toInt, 0)

  test("a non-member cannot mark a room read"):
    TestKit.withServer: server =>
      val (_, bea, roomId) = pair(server)
      val cyo = server.register("cyo")
      val ids = postAll(server, bea, roomId, 1)
      val refused = markRead(server, cyo, roomId, ids(0))
      assertEquals(refused.statusCode(), 403)
      assertEquals(ujson.read(refused.body())("error").str, "denied")

  test("a message from another room or an unknown message is invalid"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val otherRoom = server.groupRoom(ada, "Elsewhere")
      val elsewhere = postAll(server, ada, otherRoom, 1)
      val foreign = markRead(server, ada, roomId, elsewhere(0))
      assertEquals(foreign.statusCode(), 400)
      assertEquals(ujson.read(foreign.body())("error").str, "invalid")
      val unknown = markRead(server, ada, roomId, java.util.UUID.randomUUID().toString)
      assertEquals(unknown.statusCode(), 400)
      val malformed = server.post(s"/api/rooms/$roomId/read", """{"messageId":"nope"}""", ada.cookie)
      assertEquals(malformed.statusCode(), 400)
      assertEquals(roomItem(server, bea, roomId)("unreadCount").num.toInt, 0)

  test("a message posted after the marked newest message was deleted is unread and can be marked read"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, bea, roomId, 2)
      assertEquals(markRead(server, ada, roomId, ids(1)).statusCode(), 204)
      assertEquals(server.delete(s"/api/messages/${ids(1)}", bea.cookie).statusCode(), 204)
      val later = postAll(server, bea, roomId, 1)
      assertEquals(roomItem(server, ada, roomId)("unreadCount").num.toInt, 1)
      assertEquals(markRead(server, ada, roomId, later(0)).statusCode(), 204)
      val listed = roomItem(server, ada, roomId)
      assertEquals(listed("unreadCount").num.toInt, 0)
      assertEquals(listed("lastReadMessageId").str, later(0))

  test("call lines do not count as unread, only text messages do"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      postAll(server, bea, roomId, 1)
      server.execute(
        "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) VALUES " +
          s"(lower(hex(randomblob(16))), '$roomId', '${bea.id}', 'voice', 'call-a', 'call_started', 1), " +
          s"(lower(hex(randomblob(16))), '$roomId', '${bea.id}', 'voice', 'call-b', 'call_ended', 2)",
      )
      assertEquals(roomItem(server, ada, roomId)("unreadCount").num.toInt, 1)

  test("an account that joins a room with history starts with nothing unread"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      server.befriend(ada, bea)
      val roomId = server.groupRoom(ada, "History")
      val ids = postAll(server, ada, roomId, 3)
      val invited = server.post(s"/api/rooms/$roomId/invites", ujson.Obj("accountId" -> bea.id).render(), ada.cookie)
      assertEquals(invited.statusCode(), 200, invited.body())
      val inviteId = ujson.read(invited.body())("id").str
      val accepted = server.post(s"/api/invites/$inviteId/accept", "", bea.cookie)
      assertEquals(accepted.statusCode(), 200, accepted.body())
      val listed = roomItem(server, bea, roomId)
      assertEquals(listed("unreadCount").num.toInt, 0)
      assertEquals(listed("lastReadMessageId").str, ids(2))
      postAll(server, ada, roomId, 1)
      assertEquals(roomItem(server, bea, roomId)("unreadCount").num.toInt, 1)

  test("the unread count stops at 999"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      server.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1005) " +
          "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) " +
          s"SELECT lower(hex(randomblob(16))), '$roomId', '${bea.id}', 'bulk', " +
          "lower(hex(randomblob(16))), 'text', 1 FROM n",
      )
      assertEquals(roomItem(server, ada, roomId)("unreadCount").num.toInt, 999)
      assertEquals(roomItem(server, bea, roomId)("unreadCount").num.toInt, 0)

  test("a marker that moves is announced to every socket of the reader and to nobody else"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, bea, roomId, 2)
      val firstTab = server.connect(ada)
      val secondTab = server.connect(ada)
      val beaSocket = server.connect(bea)
      try
        assertEquals(markRead(server, ada, roomId, ids(1)).statusCode(), 204)
        for socket <- Seq(firstTab, secondTab) do
          val frame = socket.await(TestKit.isFrame("read", roomId))
          assertEquals(frame("messageId").str, ids(1))
        beaSocket.never(TestKit.frameType("read"))
        assertEquals(markRead(server, ada, roomId, ids(0)).statusCode(), 204)
        firstTab.never(TestKit.frameType("read"))
      finally
        firstTab.close()
        secondTab.close()
        beaSocket.close()

  private def pair(server: Server): (Member, Member, String) =
    val ada = server.register("ada")
    val bea = server.register("bea")
    (ada, bea, server.directRoom(ada, bea))

  private def postAll(server: Server, author: Member, roomId: String, count: Int): Vector[String] =
    Vector.tabulate(count) { index =>
      val posted = server.postText(author, roomId, s"message $index")
      assertEquals(posted.statusCode(), 200, posted.body())
      ujson.read(posted.body())("id").str
    }

  private def markRead(server: Server, member: Member, roomId: String, messageId: String) =
    server.post(s"/api/rooms/$roomId/read", ujson.Obj("messageId" -> messageId).render(), member.cookie)

  private def roomItem(server: Server, member: Member, roomId: String): ujson.Value =
    val listed = server.get("/api/rooms", member.cookie)
    assertEquals(listed.statusCode(), 200, listed.body())
    ujson.read(listed.body())("rooms").arr.find(_("id").str == roomId).getOrElse(fail("room not listed"))
