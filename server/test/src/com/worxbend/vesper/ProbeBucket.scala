package com.worxbend.vesper

import java.net.InetSocketAddress
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer

/**
 * Loopback bucket that accepts the startup write probe.
 * Presign and page tests still have to pass that check before the server listens.
 */
final class ProbeBucket private (val endpoint: String, server: HttpServer, pool: ExecutorService)
    extends AutoCloseable:
  override def close(): Unit =
    server.stop(0)
    pool.shutdownNow()
    ()

object ProbeBucket:
  val Region: String = "us-east-1"
  private val ProbeMarker: String = "vesper-startup-check/"

  def open(): ProbeBucket =
    val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)
    val pool = Executors.newCachedThreadPool((task: Runnable) => daemon(task))
    server.createContext("/", exchange => answer(exchange))
    server.setExecutor(pool)
    server.start()
    new ProbeBucket(endpointOn(server), server, pool)

  private def endpointOn(server: HttpServer): String =
    "http://127.0.0.1:" + server.getAddress.getPort

  private def daemon(task: Runnable): Thread =
    val thread = new Thread(task, "probe-bucket")
    thread.setDaemon(true)
    thread

  private def answer(exchange: HttpExchange): Unit =
    drain(exchange)
    mark(exchange)
    val method = exchange.getRequestMethod
    exchange.sendResponseHeaders(statusOf(method), bodyLength(method))
    exchange.close()

  private def drain(exchange: HttpExchange): Unit =
    val body = exchange.getRequestBody
    try body.readAllBytes()
    finally body.close()
    ()

  private def mark(exchange: HttpExchange): Unit =
    val headers = exchange.getResponseHeaders
    headers.add("x-amz-request-id", "probe")
    headers.add("x-amz-id-2", "probe")
    headers.add("x-amz-bucket-region", Region)
    if exchange.getRequestMethod == "PUT" then headers.add("ETag", "\"probe\"")
    if isProbeHead(exchange) then headers.set("Content-Length", "1")

  private def isProbeHead(exchange: HttpExchange): Boolean =
    exchange.getRequestMethod == "HEAD" && exchange.getRequestURI.getPath.contains(ProbeMarker)

  private def statusOf(method: String): Int =
    if method == "DELETE" then 204 else 200

  private def bodyLength(method: String): Long =
    if method == "HEAD" || method == "DELETE" then -1L else 0L
