package com.worxbend.vesper.message

import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

class DeltaTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("after returns the newer messages oldest first, with hasMore false and no deletions"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, ada, roomId, 4)
      val delta = after(server, bea, roomId, ids(0))
      assertEquals(delta("messages").arr.map(_("id").str).toVector, ids.drop(1))
      assertEquals(delta("hasMore").bool, false)
      assertEquals(delta("deletedIds").arr.toVector, Vector.empty)

  test("before keeps paging newest first and carries no delta fields"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, ada, roomId, 3)
      val page = server.get(s"/api/rooms/$roomId/messages?before=${ids(2)}", bea.cookie)
      assertEquals(page.statusCode(), 200)
      val body = ujson.read(page.body())
      assertEquals(body("messages").arr.map(_("id").str).toVector, Vector(ids(1), ids(0)))
      assertEquals(body.obj.contains("hasMore"), false)
      assertEquals(body.obj.contains("deletedIds"), false)

  test("a delta stops at 200 messages and says more are waiting"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val cursor = postAll(server, ada, roomId, 1).head
      server.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 205) " +
          "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) " +
          s"SELECT printf('00000000-0000-4000-8000-%012d', i), '$roomId', '${ada.id}', " +
          "'bulk ' || i, 'client-' || i, 'text', 1 FROM n",
      )
      val delta = after(server, bea, roomId, cursor)
      val ids = delta("messages").arr.map(_("id").str).toVector
      assertEquals(ids.length, 200)
      assertEquals(ids.head, bulkId(1))
      assertEquals(ids.last, bulkId(200))
      assertEquals(delta("hasMore").bool, true)
      val rest = after(server, bea, roomId, ids.last)
      assertEquals(rest("messages").arr.map(_("id").str).toVector, Vector.tabulate(5)(i => bulkId(i + 201)))
      assertEquals(rest("hasMore").bool, false)

  test("deletedIds lists messages deleted after the cursor was written, and a deleted cursor still works"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, ada, roomId, 4)
      assertEquals(server.delete(s"/api/messages/${ids(1)}", ada.cookie).statusCode(), 204)
      assertEquals(server.delete(s"/api/messages/${ids(2)}", ada.cookie).statusCode(), 204)
      val delta = after(server, bea, roomId, ids(0))
      assertEquals(delta("messages").arr.map(_("id").str).toVector, Vector(ids(3)))
      assertEquals(delta("deletedIds").arr.map(_.str).toSet, Set(ids(1), ids(2)))
      val fromDeleted = after(server, bea, roomId, ids(1))
      assertEquals(fromDeleted("messages").arr.map(_("id").str).toVector, Vector(ids(3)))
      assert(fromDeleted("deletedIds").arr.map(_.str).contains(ids(2)))

  test("a message posted after the newest one was deleted still comes after the deleted cursor"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, ada, roomId, 3)
      assertEquals(server.delete(s"/api/messages/${ids(2)}", ada.cookie).statusCode(), 204)
      val later = postAll(server, ada, roomId, 1)
      val delta = after(server, bea, roomId, ids(2))
      assertEquals(delta("messages").arr.map(_("id").str).toVector, later)
      val older = server.get(s"/api/rooms/$roomId/messages?before=${later(0)}", bea.cookie)
      assertEquals(ujson.read(older.body())("messages").arr.map(_("id").str).toVector, Vector(ids(1), ids(0)))

  test("a non-member cannot read a delta, and bad cursors are invalid"):
    TestKit.withServer: server =>
      val (ada, _, roomId) = pair(server)
      val cyo = server.register("cyo")
      val ids = postAll(server, ada, roomId, 2)
      assertEquals(server.get(s"/api/rooms/$roomId/messages?after=${ids(0)}", cyo.cookie).statusCode(), 403)
      val unknown = server.get(s"/api/rooms/$roomId/messages?after=${java.util.UUID.randomUUID()}", ada.cookie)
      assertEquals(unknown.statusCode(), 400)
      assertEquals(server.get(s"/api/rooms/$roomId/messages?after=nope", ada.cookie).statusCode(), 400)
      val both = server.get(s"/api/rooms/$roomId/messages?after=${ids(0)}&before=${ids(1)}", ada.cookie)
      assertEquals(both.statusCode(), 400)

  test("a cursor from another room is invalid"):
    TestKit.withServer: server =>
      val (ada, _, roomId) = pair(server)
      val otherRoom = server.groupRoom(ada, "Elsewhere")
      val elsewhere = postAll(server, ada, otherRoom, 1)
      assertEquals(server.get(s"/api/rooms/$roomId/messages?after=${elsewhere(0)}", ada.cookie).statusCode(), 400)

  test("viewers of the room hear a deleted message"):
    TestKit.withServer: server =>
      val (ada, bea, roomId) = pair(server)
      val ids = postAll(server, ada, roomId, 1)
      val viewer = server.connect(bea)
      try
        viewer.send(s"""{"type":"join","roomId":"$roomId"}""")
        viewer.await(TestKit.isFrame("roster", roomId))
        assertEquals(server.delete(s"/api/messages/${ids(0)}", ada.cookie).statusCode(), 204)
        val frame = viewer.await(TestKit.isFrame("messageDeleted", roomId))
        assertEquals(frame("messageId").str, ids(0))
      finally viewer.close()

  private def bulkId(index: Int): String =
    f"00000000-0000-4000-8000-$index%012d"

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

  private def after(server: Server, member: Member, roomId: String, cursor: String): ujson.Value =
    val response = server.get(s"/api/rooms/$roomId/messages?after=$cursor", member.cookie)
    assertEquals(response.statusCode(), 200, response.body())
    ujson.read(response.body())
