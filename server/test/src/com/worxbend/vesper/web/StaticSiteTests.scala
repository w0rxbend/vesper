package com.worxbend.vesper.web

import java.nio.file.Files

import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.TestKit

class StaticSiteTests extends munit.FunSuite:
  test("the web directory serves assets with a long cache and falls back to index.html"):
    val site = Files.createTempDirectory("vesper-web")
    Files.writeString(site.resolve("index.html"), "<!doctype html><title>Vesper</title>")
    Files.createDirectories(site.resolve("assets"))
    Files.writeString(site.resolve("assets").resolve("app-1a2b.js"), "console.log(1)")
    val config = AppConfig.local(TestKit.tempDatabase()).copy(webDirectory = Some(site))
    TestKit.withServer(config): server =>
      val asset = server.get("/assets/app-1a2b.js")
      assertEquals(asset.statusCode(), 200)
      assertEquals(asset.headers().firstValue("cache-control").orElse(""), "public, max-age=31536000, immutable")
      val deepLink = server.get("/rooms/some-room")
      assertEquals(deepLink.statusCode(), 200)
      assert(deepLink.body().contains("<title>Vesper</title>"))
      assertEquals(deepLink.headers().firstValue("cache-control").orElse(""), "no-cache")
      val policy = deepLink.headers().firstValue("content-security-policy").orElse("")
      assert(policy.contains("connect-src 'self' ws://127.0.0.1:7880"))
      assert(policy.contains("object-src 'none'"))
      assert(policy.contains("font-src 'self';"))
      assert(!policy.contains("googleapis"))
      assert(!policy.contains("gstatic"))
      assertEquals(
        deepLink.headers().firstValue("permissions-policy").orElse(""),
        "camera=(self), microphone=(self), display-capture=(self), geolocation=()",
      )
      assertEquals(server.get("/").statusCode(), 200)
      // API paths never fall back to the page.
      assertEquals(server.get("/api/nope").statusCode(), 404)
      assertEquals(server.get("/assets/missing.js").statusCode(), 404)
