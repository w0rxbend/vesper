package com.worxbend.vesper.file

import java.net.InetSocketAddress
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

import scala.jdk.CollectionConverters.CollectionHasAsScala
import scala.util.Try

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer

import com.worxbend.vesper.App
import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.S3Settings
import com.worxbend.vesper.StorageConfig
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.UploadMode

/** Startup checks an s3 bucket before it listens, and the error hides both keys. */
class StorageCheckTests extends munit.FunSuite:
  private val Bucket: String = "vesper"
  private val AccessKey: String = "oci-access-not-real"
  private val SecretKey: String = "oci-secret-not-real"
  private val ProbeMarker: String = "vesper-startup-check/"

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(60, "s")

  test("startup refuses an unreachable bucket and hides the storage keys"):
    val settings = closedSettings()
    val config = AppConfig.local(TestKit.tempDatabase()).copy(
      port = 0,
      storage = StorageConfig.S3(settings, UploadMode.Proxy),
    )
    val started = Try(App.listen(config))
    try assertRefused(started, settings)
    finally started.toOption.foreach(_.stop())

  test("startup writes a probe and deletes it when the bucket accepts writes"):
    val fake = startFake()
    try
      val store = S3BlobStore.open(settingsFor(fake), UploadMode.Proxy)
      try assertProbeRemoved(fake.seen)
      finally store.close()
    finally stopFake(fake)

  private def closedSettings(): S3Settings =
    S3Settings(URI.create(TestKit.closedUrl()), "us-ashburn-1", Bucket, AccessKey, SecretKey, true)

  private def assertRefused(started: Try[App.Running], settings: S3Settings): Unit =
    val thrown = started.failed.toOption match
      case Some(failure: java.io.IOException) => failure
      case Some(other) => throw other
      case None => fail("startup accepted an unreachable bucket")
    val message = textOf(thrown)
    assert(!message.contains(settings.secretKey))
    assert(!message.contains(settings.accessKey))
    assert(message.contains(s"Bucket '${settings.bucket}'"))
    assert(message.contains("not reachable or not writable"))
    assert(message.contains("ConnectException"), message)

  private def textOf(failure: Throwable): String =
    failure.toString + Option(failure.getCause).map(cause => "\n" + textOf(cause)).getOrElse("")

  private def assertProbeRemoved(seen: Seen): Unit =
    assert(!seen.secretSeen.get())
    val put = callIndex(seen, "PUT")
    val removed = callIndex(seen, "DELETE")
    assert(put >= 0 && removed > put, seen.calls.toString)
    assertEquals(callPath(seen, put), callPath(seen, removed))
    assert(callPath(seen, put).contains(ProbeMarker))
    assert(callsBetween(seen, put, removed).contains("HEAD"))

  private def callIndex(seen: Seen, method: String): Int =
    seen.calls.asScala.toList.indexWhere(_.startsWith(method + " "))

  private def callPath(seen: Seen, index: Int): String =
    seen.calls.get(index).dropWhile(_ != ' ').drop(1)

  private def callsBetween(seen: Seen, from: Int, until: Int): String =
    seen.calls.subList(from + 1, until).toString

  private def settingsFor(fake: Fake): S3Settings =
    val port = fake.server.getAddress.getPort
    S3Settings(URI.create(s"http://127.0.0.1:$port"), "us-east-1", Bucket, AccessKey, SecretKey, true)

  private def startFake(): Fake =
    val seen = new Seen(new CopyOnWriteArrayList[String](), new AtomicBoolean(false))
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    val pool = Executors.newCachedThreadPool((task: Runnable) => daemon(task))
    server.createContext("/", exchange => answer(exchange, seen))
    server.setExecutor(pool)
    server.start()
    new Fake(server, seen, pool)

  private def stopFake(fake: Fake): Unit =
    fake.server.stop(0)
    fake.pool.shutdownNow()
    ()

  private def daemon(task: Runnable): Thread =
    val thread = new Thread(task, "storage-check-fake")
    thread.setDaemon(true)
    thread

  private def answer(exchange: HttpExchange, seen: Seen): Unit =
    record(exchange, seen)
    drain(exchange)
    respond(exchange)

  private def record(exchange: HttpExchange, seen: Seen): Unit =
    seen.calls.add(exchange.getRequestMethod + " " + exchange.getRequestURI.getPath)
    if headerHas(exchange) then seen.secretSeen.set(true)

  private def headerHas(exchange: HttpExchange): Boolean =
    exchange.getRequestHeaders.values().asScala.exists(_.asScala.exists(_.contains(SecretKey)))

  private def drain(exchange: HttpExchange): Unit =
    val body = exchange.getRequestBody
    try body.readAllBytes()
    finally body.close()
    ()

  private def respond(exchange: HttpExchange): Unit =
    val method = exchange.getRequestMethod
    val path = exchange.getRequestURI.getPath
    markHeaders(exchange, method, path)
    exchange.sendResponseHeaders(statusOf(method), bodyLength(method))
    exchange.close()

  private def markHeaders(exchange: HttpExchange, method: String, path: String): Unit =
    val headers = exchange.getResponseHeaders
    headers.add("x-amz-request-id", "probe")
    headers.add("x-amz-id-2", "probe")
    headers.add("x-amz-bucket-region", "us-east-1")
    if method == "PUT" then headers.add("ETag", "\"probe\"")
    if method == "HEAD" && path.contains(ProbeMarker) then headers.set("Content-Length", "1")

  private def statusOf(method: String): Int =
    if method == "DELETE" then 204 else 200

  private def bodyLength(method: String): Long =
    if method == "HEAD" || method == "DELETE" then -1L else 0L

  private final class Seen(val calls: CopyOnWriteArrayList[String], val secretSeen: AtomicBoolean)
  private final class Fake(val server: HttpServer, val seen: Seen, val pool: ExecutorService)
