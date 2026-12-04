package com.worxbend.vesper

import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.sql.DriverManager
import java.time.Duration

class HealthTests extends munit.FunSuite:
  test("GET /health returns ok"):
    val database = tempDatabase()
    val running = App.listen(database, 0)
    try
      val response = health(running.port)
      assertEquals(response.statusCode(), 200)
      assertEquals(response.body(), "ok")
    finally running.stop()

  test("a missing database file is created with write-ahead logging"):
    val database = tempDatabase()
    assertEquals(Files.exists(database), false)
    val running = App.listen(database, 0)
    try
      assertEquals(Files.exists(database), true)
      assertEquals(journalMode(database), "wal")
    finally running.stop()

  test("stopping the process releases the database file"):
    val database = tempDatabase()
    val first = App.listen(database, 0)
    first.stop()
    val second = App.listen(database, 0)
    try
      val response = health(second.port)
      assertEquals(response.statusCode(), 200)
    finally second.stop()

  private def tempDatabase(): Path =
    Files.createTempDirectory("vesper").resolve("vesper.sqlite")

  private def health(port: Int): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(URI.create(s"http://127.0.0.1:$port/health"))
      .timeout(Duration.ofSeconds(5))
      .GET()
      .build()
    // JDK HttpClient defaults to HTTP/2 and drops a cleartext 2xx if the server closes early.
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build().send(
      request,
      HttpResponse.BodyHandlers.ofString(),
    )

  private def journalMode(database: Path): String =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try
        val rows = statement.executeQuery("PRAGMA journal_mode")
        try
          if !rows.next() then fail("journal_mode returned no row")
          rows.getString(1)
        finally rows.close()
      finally statement.close()
    finally connection.close()
