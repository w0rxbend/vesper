package com.worxbend.vesper.message

import java.util.UUID
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

class AroundTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("around returns 25 before, the message, and 25 after, newest first"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      seed(server, ada, roomId, 60)
      val body = around(server, ada, roomId, bulkId(30))
      val ids = messageIds(body)
      assertEquals(ids.length, 51)
      assertEquals(ids.head, bulkId(55))
      assertEquals(ids(25), bulkId(30))
      assertEquals(ids.last, bulkId(5))
      assertEquals(body("hasOlder").bool, true)
      assertEquals(body("hasNewer").bool, true)
      assertEquals(body.obj.contains("hasMore"), false)
      assertEquals(body.obj.contains("deletedIds"), false)

  test("around the oldest message has no older rows"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      seed(server, ada, roomId, 60)
      val body = around(server, ada, roomId, bulkId(1))
      val ids = messageIds(body)
      assertEquals(ids.head, bulkId(26))
      assertEquals(ids.last, bulkId(1))
      assertEquals(ids.length, 26)
      assertEquals(body("hasOlder").bool, false)
      assertEquals(body("hasNewer").bool, true)

  test("around the newest message has no newer rows"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      seed(server, ada, roomId, 60)
      val body = around(server, ada, roomId, bulkId(60))
      val ids = messageIds(body)
      assertEquals(ids.head, bulkId(60))
      assertEquals(ids.last, bulkId(35))
      assertEquals(ids.length, 26)
      assertEquals(body("hasOlder").bool, true)
      assertEquals(body("hasNewer").bool, false)

  test("a room shorter than the window returns every message and both edges"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val ids = postAll(server, ada, roomId, 3)
      val body = around(server, ada, roomId, ids(1))
      assertEquals(messageIds(body), Vector(ids(2), ids(1), ids(0)))
      assertEquals(body("hasOlder").bool, false)
      assertEquals(body("hasNewer").bool, false)

  test("the only message is the whole window"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val ids = postAll(server, ada, roomId, 1)
      val body = around(server, ada, roomId, ids(0))
      assertEquals(messageIds(body), ids)
      assertEquals(body("hasOlder").bool, false)
      assertEquals(body("hasNewer").bool, false)

  test("a non-member is denied the same way as a message read"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val ids = postAll(server, ada, roomId, 1)
      val cyo = server.register("cyo")
      val aroundResponse = server.get(aroundPath(roomId, ids(0)), cyo.cookie)
      val read = server.get(s"/api/rooms/$roomId/messages", cyo.cookie)
      assertEquals(aroundResponse.statusCode(), read.statusCode())
      assertEquals(ujson.read(aroundResponse.body()), ujson.read(read.body()))

  test("an unknown id is denied the same way as an unknown before cursor"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      postAll(server, ada, roomId, 1)
      val missing = UUID.randomUUID().toString
      assertSameDenial(server, ada, aroundPath(roomId, missing), s"/api/rooms/$roomId/messages?before=$missing")

  test("a message from another room is denied the same way as a before cursor from that room"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val other = server.groupRoom(ada, "Elsewhere")
      val ids = postAll(server, ada, other, 1)
      assertSameDenial(server, ada, aroundPath(roomId, ids(0)), s"/api/rooms/$roomId/messages?before=${ids(0)}")

  test("a deleted message is denied the same way as an unknown before cursor"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val ids = postAll(server, ada, roomId, 1)
      assertEquals(server.delete(s"/api/messages/${ids(0)}", ada.cookie).statusCode(), 204)
      val missing = UUID.randomUUID().toString
      assertSameDenial(server, ada, aroundPath(roomId, ids(0)), s"/api/rooms/$roomId/messages?before=$missing")

  test("around combined with before is invalid"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val ids = postAll(server, ada, roomId, 2)
      val mixed = server.get(s"${aroundPath(roomId, ids(0))}&before=${ids(1)}", ada.cookie)
      assertEquals(mixed.statusCode(), 400)
      assertEquals(ujson.read(mixed.body())("error").str, "invalid")

  test("around combined with after is invalid"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val ids = postAll(server, ada, roomId, 2)
      val mixed = server.get(s"${aroundPath(roomId, ids(0))}&after=${ids(1)}", ada.cookie)
      assertEquals(mixed.statusCode(), 400)
      assertEquals(ujson.read(mixed.body())("error").str, "invalid")

  test("a malformed id is invalid"):
    TestKit.withServer: server =>
      val (ada, roomId) = room(server)
      val response = server.get(aroundPath(roomId, "nope"), ada.cookie)
      assertEquals(response.statusCode(), 400)
      assertEquals(ujson.read(response.body())("error").str, "invalid")

  private def room(server: Server): (Member, String) =
    val ada = server.register("ada")
    (ada, server.groupRoom(ada, "Night Watch"))

  private def around(server: Server, member: Member, roomId: String, messageId: String): ujson.Value =
    val response = server.get(aroundPath(roomId, messageId), member.cookie)
    assertEquals(response.statusCode(), 200, response.body())
    ujson.read(response.body())

  private def aroundPath(roomId: String, messageId: String): String =
    s"/api/rooms/$roomId/messages?around=$messageId"

  private def messageIds(body: ujson.Value): Vector[String] =
    body("messages").arr.map(_("id").str).toVector

  private def assertSameDenial(server: Server, member: Member, leftPath: String, rightPath: String): Unit =
    val left = server.get(leftPath, member.cookie)
    val right = server.get(rightPath, member.cookie)
    assertEquals(left.statusCode(), right.statusCode())
    assertEquals(ujson.read(left.body()), ujson.read(right.body()))

  private def postAll(server: Server, author: Member, roomId: String, count: Int): Vector[String] =
    Vector.tabulate(count) { index =>
      val posted = server.postText(author, roomId, s"message $index")
      assertEquals(posted.statusCode(), 200, posted.body())
      ujson.read(posted.body())("id").str
    }

  private def seed(server: Server, author: Member, roomId: String, count: Int): Unit =
    server.execute(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < " + count + ") " +
        "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) " +
        s"SELECT printf('00000000-0000-4000-8000-%012d', i), '$roomId', '${author.id}', " +
        "'bulk ' || i, 'client-' || i, 'text', i FROM n",
    )

  private def bulkId(index: Int): String =
    f"00000000-0000-4000-8000-$index%012d"
