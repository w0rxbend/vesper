package com.worxbend.vesper.room

import com.worxbend.vesper.TestKit

import scala.concurrent.duration.Duration as ScalaDuration

class RoomListTests extends munit.FunSuite:
  override val munitTimeout: ScalaDuration = ScalaDuration(60, "s")

  test("GET /api/rooms lists only the caller's rooms, newest activity first"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val cyo = server.register("cyo")
      val direct = server.directRoom(ada, bea)
      val group = server.groupRoom(ada, "Night Watch")
      val hidden = server.groupRoom(cyo, "Cyo only")
      assertEquals(server.postText(ada, direct, "latest word").statusCode(), 200)

      val adaRooms = rooms(server, ada)
      assertEquals(adaRooms.map(_("id").str), Vector(direct, group))
      val directRow = adaRooms.head
      assertEquals(directRow("kind").str, "direct")
      assertEquals(directRow("name").str, "Bea")
      assertEquals(directRow("memberCount").num.toInt, 2)
      assertEquals(directRow("callMode").str, "idle")
      assertEquals(directRow("peer")("id").str, bea.id)
      assertEquals(directRow("peer")("handle").str, "bea")
      assertEquals(directRow("lastMessage")("body").str, "latest word")
      assertEquals(directRow("lastMessage")("authorId").str, ada.id)
      assert(directRow("lastMessage")("createdAt").num > 0)
      val groupRow = adaRooms(1)
      assertEquals(groupRow("kind").str, "group")
      assertEquals(groupRow("peer"), ujson.Null)
      assertEquals(groupRow("lastMessage"), ujson.Null)

      assertEquals(rooms(server, bea).map(_("id").str), Vector(direct))
      assertEquals(rooms(server, cyo).map(_("id").str), Vector(hidden))
      assert(!rooms(server, bea).exists(_("id").str == hidden))

  test("GET /api/rooms needs a session"):
    TestKit.withServer: server =>
      assertEquals(server.get("/api/rooms").statusCode(), 401)

  test("GET /api/rooms/{id} carries an idle call block"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val group = server.groupRoom(ada, "Night Watch")
      val room = ujson.read(server.get(s"/api/rooms/$group", ada.cookie).body())
      assertEquals(room("call")("mode").str, "idle")
      assertEquals(room("call")("participants").arr.toVector, Vector.empty)

  private def rooms(server: TestKit.Server, member: TestKit.Member): Vector[ujson.Value] =
    val response = server.get("/api/rooms", member.cookie)
    assertEquals(response.statusCode(), 200, response.body())
    ujson.read(response.body())("rooms").arr.toVector
