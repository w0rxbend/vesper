package com.worxbend.vesper.profile

import java.nio.charset.StandardCharsets

import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member
import com.worxbend.vesper.TestKit.Server

class AvatarTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  private val PngMagic: Array[Byte] = Array(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a).map(_.toByte)
  private val Png: Array[Byte] = PngMagic ++ Array.fill[Byte](200)(7)

  test("an uploaded PNG is served back to its owner with an ETag and a private one-day cache"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val url = upload(server, ada, Png, "image/png")
      assert(url.startsWith(s"/api/avatars/${ada.id}?v="), url)
      val served = server.get(url, ada.cookie)
      assertEquals(served.statusCode(), 200)
      assertEquals(served.headers().firstValue("content-type").orElse(""), "image/png")
      assertEquals(served.headers().firstValue("cache-control").orElse(""), "private, max-age=86400")
      val tag = served.headers().firstValue("etag").orElse("")
      assertEquals(tag, "\"" + url.substring(url.indexOf("?v=") + 3) + "\"")
      assertEquals(ujson.read(server.get("/api/account", ada.cookie).body())("avatarUrl").str, url)
      val revalidated = server.send(
        server.request(url).header("cookie", "vesper_session=" + ada.cookie).header("if-none-match", tag).GET().build(),
      )
      assertEquals(revalidated.statusCode(), 304)

  test("the browser's claimed type does not matter: a GIF, HTML or text body is refused as PNG"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bodies = Seq(
        "GIF89a-not-allowed".getBytes(StandardCharsets.US_ASCII),
        "<!doctype html><script>alert(1)</script>".getBytes(StandardCharsets.UTF_8),
        "just some text".getBytes(StandardCharsets.UTF_8),
        Array.emptyByteArray,
      )
      for body <- bodies do
        val refused = server.putBytes("/api/account/avatar", body, "image/png", ada.cookie)
        assertEquals(refused.statusCode(), 415, new String(body, StandardCharsets.UTF_8))
      assertEquals(ujson.read(server.get("/api/account", ada.cookie).body())("avatarUrl"), ujson.Null)

  test("an image over 2 MiB is 413"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val large = PngMagic ++ Array.fill[Byte](2 * 1024 * 1024)(1)
      val refused = server.putBytes("/api/account/avatar", large, "image/png", ada.cookie)
      assertEquals(refused.statusCode(), 413)
      val justFits = PngMagic ++ Array.fill[Byte](2 * 1024 * 1024 - PngMagic.length)(1)
      assertEquals(server.putBytes("/api/account/avatar", justFits, "image/png", ada.cookie).statusCode(), 200)

  test("a multipart upload with a file field works, and JPEG and WebP are accepted"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val jpeg = Array(0xff, 0xd8, 0xff, 0xe0).map(_.toByte) ++ Array.fill[Byte](100)(3)
      val boundary = "vesper-test-boundary"
      val multipart =
        s"--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"me.jpg\"\r\n" +
          "Content-Type: image/jpeg\r\n\r\n"
      val body = multipart.getBytes(StandardCharsets.US_ASCII) ++ jpeg ++
        s"\r\n--$boundary--\r\n".getBytes(StandardCharsets.US_ASCII)
      val formType = s"multipart/form-data; boundary=$boundary"
      val uploaded = server.putBytes("/api/account/avatar", body, formType, ada.cookie)
      assertEquals(uploaded.statusCode(), 200, uploaded.body())
      val url = ujson.read(uploaded.body())("avatarUrl").str
      assertEquals(server.get(url, ada.cookie).headers().firstValue("content-type").orElse(""), "image/jpeg")
      val webp = "RIFF".getBytes(StandardCharsets.US_ASCII) ++ Array[Byte](0, 0, 0, 0) ++
        "WEBPVP8 ".getBytes(StandardCharsets.US_ASCII)
      val webpUpload = server.putBytes("/api/account/avatar", webp, "application/octet-stream", ada.cookie)
      assertEquals(webpUpload.statusCode(), 200)

  test("only the owner, contacts and room co-members see an avatar; strangers get 404 and no address"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val cyo = server.register("cyo")
      val dan = server.register("dan")
      server.befriend(ada, bea)
      server.befriend(bea, cyo)
      val roomId = server.groupRoom(bea, "Shared")
      inviteAndAccept(server, bea, cyo, roomId)
      val url = upload(server, bea, Png, "image/png")
      assertEquals(server.get(url, ada.cookie).statusCode(), 200)
      assertEquals(server.get(url, cyo.cookie).statusCode(), 200)
      val stranger = server.get(url, dan.cookie)
      assertEquals(stranger.statusCode(), 404)
      assertEquals(ujson.read(stranger.body())("error").str, "not_found")
      assertEquals(searchAvatar(server, ada, "bea"), ujson.Str(url))
      assertEquals(searchAvatar(server, dan, "bea"), ujson.Null)
      val members = ujson.read(server.get(s"/api/rooms/$roomId", cyo.cookie).body())("members").arr
      assertEquals(members.find(_("id").str == bea.id).map(_("avatarUrl")), Some(ujson.Str(url)))
      val contacts = ujson.read(server.get("/api/contacts", ada.cookie).body()).arr
      assertEquals(contacts.find(_("id").str == bea.id).map(_("avatarUrl")), Some(ujson.Str(url)))

  test("deleting the avatar removes it and its address"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val url = upload(server, ada, Png, "image/png")
      assertEquals(server.delete("/api/account/avatar", ada.cookie).statusCode(), 204)
      assertEquals(server.get(url, ada.cookie).statusCode(), 404)
      assertEquals(ujson.read(server.get("/api/account", ada.cookie).body())("avatarUrl"), ujson.Null)

  test("a new upload replaces the old file and changes the address"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val first = upload(server, ada, Png, "image/png")
      val second = upload(server, ada, PngMagic ++ Array.fill[Byte](50)(9), "image/png")
      assertNotEquals(first, second)
      val files = java.nio.file.Files.list(server.database.getParent.resolve("files"))
      try assertEquals(files.count(), 1L)
      finally files.close()

  test("uploads are rate limited per account"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val answers = (1 to 11).map { _ =>
        server.putBytes("/api/account/avatar", Png, "image/png", ada.cookie).statusCode()
      }
      assertEquals(answers.take(10).toSet, Set(200))
      assertEquals(answers.last, 429)

  private def upload(server: Server, member: Member, bytes: Array[Byte], contentType: String): String =
    val uploaded = server.putBytes("/api/account/avatar", bytes, contentType, member.cookie)
    assertEquals(uploaded.statusCode(), 200, uploaded.body())
    ujson.read(uploaded.body())("avatarUrl").str

  private def inviteAndAccept(server: Server, from: Member, to: Member, roomId: String): Unit =
    val invited = server.post(s"/api/rooms/$roomId/invites", s"""{"accountId":"${to.id}"}""", from.cookie)
    assertEquals(invited.statusCode(), 200, invited.body())
    val inviteId = ujson.read(invited.body())("id").str
    assertEquals(server.post(s"/api/invites/$inviteId/accept", "", to.cookie).statusCode(), 200)

  private def searchAvatar(server: Server, viewer: Member, handle: String): ujson.Value =
    val found = ujson.read(server.get(s"/api/accounts?q=$handle", viewer.cookie).body()).arr
    found.find(_("handle").str == handle).map(_("avatarUrl")).getOrElse(fail("not found"))
