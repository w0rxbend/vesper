package com.worxbend.vesper.message

import java.nio.file.Path
import java.sql.Connection
import java.sql.DriverManager

import com.worxbend.vesper.App
import com.worxbend.vesper.TestKit

class SearchIndexTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a new message is found by a word, a prefix, and an accent-free spelling"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val source = "The **café** calendar https://example.com/hiddenzebra"
      val posted = server.postText(ada, roomId, source)
      assertEquals(posted.statusCode(), 200, posted.body())
      val id = ujson.read(posted.body())("id").str
      assertEquals(text(server.database, "SELECT search_text FROM messages WHERE id = '" + id + "'"), plainCafe)
      assertEquals(hits(server.database, MessageMatch, "\"cafe\""), 1L)
      assertEquals(hits(server.database, MessageMatch, "\"cal\"*"), 1L)
      assertEquals(hits(server.database, MessageMatch, "\"calendar\""), 1L)
      assertEquals(hits(server.database, MessageMatch, "\"hiddenzebra\""), 0L)
      val definition = text(server.database, "SELECT sql FROM sqlite_master WHERE name = 'messages_fts'")
      assert(definition.contains("unicode61 remove_diacritics 2"))
      assert(definition.contains("prefix='2 3'") || definition.contains("prefix = '2 3'"))
      assert(!definition.toLowerCase.contains("trigram"))

  test("a deleted message leaves the search index"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "uniquequill café")
      assertEquals(posted.statusCode(), 200, posted.body())
      val id = ujson.read(posted.body())("id").str
      assertEquals(hits(server.database, MessageMatch, "\"uniquequill\""), 1L)
      assertEquals(server.delete(s"/api/messages/$id", ada.cookie).statusCode(), 204)
      assertEquals(hits(server.database, MessageMatch, "\"uniquequill\""), 0L)

  test("a deleted file name leaves the search index"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val posted = server.postText(ada, roomId, "notes")
      assertEquals(posted.statusCode(), 200, posted.body())
      val messageId = ujson.read(posted.body())("id").str
      val fileId = "file-cafe-zebra"
      server.execute(
        "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size) VALUES (" +
          s"'$fileId', '$messageId', 'café-zebra.pdf', 'application/pdf', 12)",
      )
      assertEquals(hits(server.database, FileMatch, "\"cafe\""), 1L)
      assertEquals(hits(server.database, FileMatch, "\"zebra\""), 1L)
      server.execute(s"DELETE FROM message_files WHERE id = '$fileId'")
      assertEquals(hits(server.database, FileMatch, "\"zebra\""), 0L)
      assertEquals(hits(server.database, FileMatch, "\"cafe\""), 0L)

  test("a call line is indexed by its mode word"):
    TestKit.withServer(TestKit.callConfig()): server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val roomId = server.directRoom(ada, bea)
      val started = server.post(s"/api/rooms/$roomId/call", """{"mode":"voice"}""", ada.cookie)
      assertEquals(started.statusCode(), 200, started.body())
      assertEquals(text(server.database, "SELECT search_text FROM messages WHERE kind = 'call_started'"), "voice")
      assertEquals(hits(server.database, MessageMatch, "\"voice\""), 1L)

  test("backfill indexes rows that were stored before the search tables existed"):
    val database = TestKit.tempDatabase()
    seedRoundTwo(database)
    val first = App.listen(database, 0)
    try
      assertEquals(text(database, "SELECT body FROM messages WHERE id = 'm1'"), seededBody)
      assertEquals(text(database, "SELECT search_text FROM messages WHERE id = 'm1'"), plainCafe)
      assertEquals(hits(database, MessageMatch, "\"cafe\""), 1L)
      assertEquals(hits(database, MessageMatch, "\"cal\"*"), 1L)
      assertEquals(hits(database, MessageMatch, "\"calendar\""), 1L)
      assertEquals(hits(database, MessageMatch, "\"hiddenzebra\""), 0L)
      assertEquals(hits(database, FileMatch, "\"report\""), 1L)
      assertEquals(hits(database, FileMatch, "\"cafe\""), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages_fts"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM file_names_fts"), 1L)
    finally first.stop()
    val second = App.listen(database, 0)
    try
      assertEquals(scalar(database, "SELECT COUNT(*) FROM messages_fts"), 1L)
      assertEquals(scalar(database, "SELECT COUNT(*) FROM file_names_fts"), 1L)
    finally second.stop()

  private val seededBody: String = "The **café** calendar https://example.com/hiddenzebra"
  private val plainCafe: String = "The café calendar example.com"
  private val MessageMatch: String = "SELECT COUNT(*) FROM messages_fts WHERE messages_fts MATCH ?"
  private val FileMatch: String = "SELECT COUNT(*) FROM file_names_fts WHERE file_names_fts MATCH ?"

  private def seedRoundTwo(database: Path): Unit =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val statement = connection.createStatement()
      try
        statement.execute(
          "CREATE TABLE messages (" +
            "id TEXT PRIMARY KEY, room_id TEXT NOT NULL, author_id TEXT NOT NULL, body TEXT NOT NULL, " +
            "client_message_id TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0)",
        )
        statement.execute(
          "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) " +
            "VALUES ('m1', 'r1', 'a1', '" + seededBody + "', 'c1', 'text', 1)",
        )
        statement.execute(
          "CREATE TABLE message_files (" +
            "id TEXT PRIMARY KEY, message_id TEXT NOT NULL, original_name TEXT NOT NULL, " +
            "media_type TEXT NOT NULL, byte_size INTEGER NOT NULL)",
        )
        statement.execute(
          "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size) " +
            "VALUES ('f1', 'm1', 'Café Report.pdf', 'application/pdf', 12)",
        )
      finally statement.close()
    finally connection.close()

  private def hits(database: Path, sql: String, matchExpr: String): Long =
    withConnection(database) { connection =>
      val statement = connection.prepareStatement(sql)
      try
        statement.setString(1, matchExpr)
        val rows = statement.executeQuery()
        try
          assert(rows.next())
          rows.getLong(1)
        finally rows.close()
      finally statement.close()
    }

  private def scalar(database: Path, sql: String): Long =
    query(database, sql, _.getLong(1))

  private def text(database: Path, sql: String): String =
    query(database, sql, _.getString(1))

  private def query[A](database: Path, sql: String, read: java.sql.ResultSet => A): A =
    withConnection(database) { connection =>
      val statement = connection.createStatement()
      try
        val rows = statement.executeQuery(sql)
        try
          assert(rows.next())
          read(rows)
        finally rows.close()
      finally statement.close()
    }

  private def withConnection[A](database: Path)(read: Connection => A): A =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      val pragma = connection.createStatement()
      try pragma.execute("PRAGMA busy_timeout = 5000")
      finally pragma.close()
      read(connection)
    finally connection.close()
