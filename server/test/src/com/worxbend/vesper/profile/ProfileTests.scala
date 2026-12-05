package com.worxbend.vesper.profile

import com.worxbend.vesper.TestKit

class ProfileTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("PATCH /api/account changes only the fields it names"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val patched = server.patch("/api/account", """{"statusText":"On a walk","status":"dnd"}""", ada.cookie)
      assertEquals(patched.statusCode(), 200, patched.body())
      val body = ujson.read(patched.body())
      assertEquals(body("statusText").str, "On a walk")
      assertEquals(body("status").str, "dnd")
      assertEquals(body("displayName").str, "Ada")
      assertEquals(body("accent").str, "#7c5cff")
      val accented = server.patch("/api/account", """{"accent":"#34D399","displayName":"Ada L"}""", ada.cookie)
      assertEquals(accented.statusCode(), 200, accented.body())
      val after = ujson.read(server.get("/api/account", ada.cookie).body())
      assertEquals(after("accent").str, "#34d399")
      assertEquals(after("displayName").str, "Ada L")
      assertEquals(after("status").str, "dnd")
      assertEquals(after("statusText").str, "On a walk")

  test("PATCH /api/account refuses bad values and names the field"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val cases = Seq(
        """{"status":"away"}""" -> "Status",
        """{"accent":"#123456"}""" -> "Accent",
        s"""{"statusText":"${"x" * 81}"}""" -> "Status text",
        """{"statusText":"line\nbreak"}""" -> "Status text",
        """{"displayName":""}""" -> "Display name",
        """{"status":3}""" -> "status",
      )
      for (body, field) <- cases do
        val refused = server.patch("/api/account", body, ada.cookie)
        assertEquals(refused.statusCode(), 400, body)
        val error = ujson.read(refused.body())
        assertEquals(error("error").str, "invalid")
        assert(error("message").str.startsWith(field), error("message").str)
      assertEquals(ujson.read(server.get("/api/account", ada.cookie).body())("status").str, "online")

  test("PATCH /api/account with no known field is invalid, and 80 characters of status text fit"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      assertEquals(server.patch("/api/account", """{"nickname":"A"}""", ada.cookie).statusCode(), 400)
      val longest = server.patch("/api/account", s"""{"statusText":"${"x" * 80}"}""", ada.cookie)
      assertEquals(longest.statusCode(), 200)
      assertEquals(server.patch("/api/account", """{"statusText":""}""", ada.cookie).statusCode(), 200)

  test("the account routes need a session"):
    TestKit.withServer: server =>
      assertEquals(server.get("/api/account").statusCode(), 401)
      assertEquals(server.patch("/api/account", """{"status":"idle"}""", "").statusCode(), 401)
      assertEquals(server.get("/api/account/settings").statusCode(), 401)
