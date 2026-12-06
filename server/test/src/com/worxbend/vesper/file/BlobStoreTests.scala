package com.worxbend.vesper.file

import java.net.URI
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.nio.file.Path
import java.sql.DriverManager
import java.time.Duration

import com.worxbend.vesper.AppConfig
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.TestKit.Member

/** Message files keep working once message_files has storage columns and no size cap. */
class BlobStoreTests extends munit.FunSuite:
  private val RequestWait = Duration.ofSeconds(60)
  private val Boundary = "vesper-boundary"
  private val PngBytes: Array[Byte] =
    Array(0x89.toByte, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d)

  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(180, "s")

  test("a file stored before the storage columns existed still downloads"):
    val database = TestKit.tempDatabase()
    val config = AppConfig.local(database)
    val fileId = TestKit.withServer(config): server =>
      uploadPng(server, "legacy-quill.png")
    TestKit.execute(database, LegacyFiles*)
    TestKit.withServer(config): server =>
      val ada = Member("", server.signIn("ada@example.com"))
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(fetched.body().sameElements(PngBytes))
      assertEquals(text(database, "SELECT storage FROM message_files WHERE id = '" + fileId + "'"), "disk")
      val definition = text(database, "SELECT sql FROM sqlite_master WHERE name = 'message_files'")
      assert(!definition.contains("26214400"))
      assert(definition.contains("storage_key"))
      assertEquals(scalar(database, NameMatch), 1L)

  test("an upload and a download go through the blob store"):
    TestKit.withServer: server =>
      val fileId = uploadPng(server, "shot.png")
      assertEquals(text(server.database, "SELECT storage FROM message_files WHERE id = '" + fileId + "'"), "disk")
      val ada = Member("", server.signIn("ada@example.com"))
      val fetched = download(server, ada.cookie, fileId)
      assertEquals(fetched.statusCode(), 200)
      assert(fetched.body().sameElements(PngBytes))

  // The table this build replaces: a 25 MB cap and no storage columns. The name index is left
  // in place so the restart has to rebuild it; the copy does not keep rowids.
  private val LegacyFiles: Seq[String] = Seq(
    "CREATE TABLE message_files_legacy (" +
      "id TEXT PRIMARY KEY, " +
      "message_id TEXT NOT NULL REFERENCES messages(id), " +
      "original_name TEXT NOT NULL, " +
      "media_type TEXT NOT NULL, " +
      "byte_size INTEGER NOT NULL CHECK (byte_size >= 0 AND byte_size <= 26214400))",
    "INSERT INTO message_files_legacy(id, message_id, original_name, media_type, byte_size) " +
      "SELECT id, message_id, original_name, media_type, byte_size FROM message_files",
    "DROP TABLE message_files",
    "ALTER TABLE message_files_legacy RENAME TO message_files",
  )

  private val NameMatch: String =
    "SELECT COUNT(*) FROM file_names_fts WHERE file_names_fts MATCH '\"quill\"'"

  private def uploadPng(server: TestKit.Server, fileName: String): String =
    val ada = server.register("ada")
    val roomId = server.groupRoom(ada, "Night Watch")
    val posted = server.postText(ada, roomId, "see this")
    assertEquals(posted.statusCode(), 200, posted.body())
    val messageId = ujson.read(posted.body())("id").str
    val uploaded = upload(server, ada.cookie, roomId, messageId, fileName)
    assertEquals(uploaded.statusCode(), 200, uploaded.body())
    ujson.read(uploaded.body())("id").str

  private def upload(
    server: TestKit.Server,
    cookie: String,
    roomId: String,
    messageId: String,
    fileName: String,
  ): HttpResponse[String] =
    val request = HttpRequest
      .newBuilder(server.url(s"/api/rooms/$roomId/messages/$messageId/files"))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .header("content-type", "multipart/form-data; boundary=" + Boundary)
      .POST(HttpRequest.BodyPublishers.ofByteArray(multipart(fileName)))
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofString())

  private def multipart(fileName: String): Array[Byte] =
    val head = ("--" + Boundary + "\r\n" +
      "Content-Disposition: form-data; name=\"file\"; filename=\"" + fileName + "\"\r\n" +
      "Content-Type: image/png\r\n\r\n").getBytes(StandardCharsets.UTF_8)
    val tail = ("\r\n--" + Boundary + "--\r\n").getBytes(StandardCharsets.UTF_8)
    head ++ PngBytes ++ tail

  private def download(server: TestKit.Server, cookie: String, fileId: String): HttpResponse[Array[Byte]] =
    val request = HttpRequest
      .newBuilder(URI.create(server.url(s"/api/files/$fileId").toString))
      .timeout(RequestWait)
      .header("cookie", "vesper_session=" + cookie)
      .GET()
      .build()
    TestKit.http.send(request, HttpResponse.BodyHandlers.ofByteArray())

  private def scalar(database: Path, sql: String): Long =
    query(database, sql, _.getLong(1))

  private def text(database: Path, sql: String): String =
    query(database, sql, _.getString(1))

  private def query[A](database: Path, sql: String, read: java.sql.ResultSet => A): A =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try
        statement.execute("PRAGMA busy_timeout = 5000")
        val rows = statement.executeQuery(sql)
        try
          assert(rows.next())
          read(rows)
        finally rows.close()
      finally statement.close()
    finally connection.close()
