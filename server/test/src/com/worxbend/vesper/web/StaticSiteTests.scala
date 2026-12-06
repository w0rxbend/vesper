package com.worxbend.vesper.web

import java.net.URI
import java.nio.file.Files
import java.nio.file.Path

import scala.util.Using

import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.ProbeBucket
import com.worxbend.vesper.S3Settings
import com.worxbend.vesper.StorageConfig
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.UploadMode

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

  test("s3 adds the storage origin to image, media, and connect sources"):
    val site = Files.createTempDirectory("vesper-web")
    Files.writeString(site.resolve("index.html"), "<!doctype html><title>Vesper</title>")
    Using.resource(ProbeBucket.open()): bucket =>
      checkStoragePolicy(site, bucket)

  private def checkStoragePolicy(site: Path, bucket: ProbeBucket): Unit =
    val settings = storageSettings(bucket)
    val config = AppConfig.local(TestKit.tempDatabase()).copy(
      webDirectory = Some(site),
      storage = StorageConfig.S3(settings, UploadMode.Proxy),
    )
    TestKit.withServer(config): server =>
      val policy = server.get("/").headers().firstValue("content-security-policy").orElse("")
      assert(directive(policy, "img-src").contains(bucket.endpoint))
      assert(directive(policy, "media-src").contains(bucket.endpoint))
      assert(directive(policy, "connect-src").contains(bucket.endpoint))
      assert(!directive(policy, "script-src").contains(bucket.endpoint))
      assert(!policy.contains("storage-secret"))

  private def storageSettings(bucket: ProbeBucket): S3Settings =
    S3Settings(URI.create(bucket.endpoint), ProbeBucket.Region, "vesper", "vesper-test", "storage-secret", true)

  private def directive(policy: String, name: String): String =
    policy.split(';').iterator.map(_.trim).find(_.startsWith(name)).getOrElse("")
