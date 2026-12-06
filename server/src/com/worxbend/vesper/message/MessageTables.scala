package com.worxbend.vesper.message

import java.sql.PreparedStatement
import java.sql.ResultSet
import scala.annotation.tailrec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import com.worxbend.vesper.Schema
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store

object MessageTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(MessagesSql, _ => ())
      // Databases from before created_at existed get the column; old rows read as 0.
      Schema.addColumnIfMissing(sql, "messages", "created_at", "INTEGER NOT NULL DEFAULT 0")
      // DEFAULT '' keeps inserts that still name the old columns. The app sets the real text.
      Schema.addColumnIfMissing(sql, "messages", "search_text", "TEXT NOT NULL DEFAULT ''")
      sql.update(RoomIndexSql, _ => ())
      sql.update(DeletionsSql, _ => ())
      sql.update(DeletionsByRoomSql, _ => ())
      sql.update(SequenceSql, _ => ())
      sql.update(SeedSequenceSql, _ => ())
      createSearchIndex(sql)
      ()
    }

  /** Drops tombstones older than `TombstoneKeepMillis`; a cache older than that reloads the room. */
  def purgeTombstones(store: Store, nowMillis: Long): Int =
    store.transact { sql =>
      sql.update(PurgeDeletionsSql, statement => statement.setLong(1, nowMillis - TombstoneKeepMillis))
    }

  val TombstoneKeepMillis: Long = 30L * 24L * 60L * 60L * 1000L

  /** Fills search_text and messages_fts for rows written before the index existed. Runs once. */
  def backfill(store: Store): Unit =
    indexMissing(store).foreach(count => log.info(s"Backfilled $count messages into the search index"))

  // A tombstone per deleted message, so `after` deltas can report deletions. It keeps the
  // message's rowid and created_at: a deleted cursor still marks its place in the log.
  private val DeletionsSql: String =
    "CREATE TABLE IF NOT EXISTS message_deletions (" +
      "message_id TEXT PRIMARY KEY, " +
      "room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "message_rowid INTEGER NOT NULL, " +
      "created_at INTEGER NOT NULL, " +
      "deleted_at INTEGER NOT NULL)"

  private val DeletionsByRoomSql: String =
    "CREATE INDEX IF NOT EXISTS message_deletions_by_room ON message_deletions(room_id, deleted_at)"

  private val PurgeDeletionsSql: String =
    "DELETE FROM message_deletions WHERE deleted_at < ?"

  // The highest rowid ever given to a message. SQLite hands out MAX(rowid) + 1, so
  // without this row a message posted after the newest one was deleted would reuse the
  // deleted rowid, and cursors, tombstones and read markers that hold it would point
  // at the new message. The seed covers rowids that only tombstones still remember.
  private val SequenceSql: String =
    "CREATE TABLE IF NOT EXISTS message_sequence (" +
      "id INTEGER PRIMARY KEY CHECK (id = 1), " +
      "last INTEGER NOT NULL)"

  private val SeedSequenceSql: String =
    "INSERT OR IGNORE INTO message_sequence(id, last) SELECT 1, MAX(" +
      "COALESCE((SELECT MAX(rowid) FROM messages), 0), " +
      "COALESCE((SELECT MAX(message_rowid) FROM message_deletions), 0))"

  private val MessagesSql: String =
    "CREATE TABLE IF NOT EXISTS messages (" +
      "id TEXT PRIMARY KEY, " +
      "room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "author_id TEXT NOT NULL REFERENCES accounts(id), " +
      "body TEXT NOT NULL, " +
      "client_message_id TEXT NOT NULL, " +
      "kind TEXT NOT NULL CHECK (kind IN ('text', 'call_started', 'call_ended')), " +
      "created_at INTEGER NOT NULL DEFAULT 0, " +
      "search_text TEXT NOT NULL DEFAULT '', " +
      "UNIQUE (author_id, client_message_id))"

  private val RoomIndexSql: String =
    "CREATE INDEX IF NOT EXISTS messages_by_room ON messages(room_id)"

  // External content does not keep a copy of the text. The delete command repeats it,
  // or the tokens stay behind. An update does not fire the insert trigger, so backfill
  // writes the index itself.
  private val MessagesFtsSql: String =
    "CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(" +
      "search_text, content='messages', content_rowid='rowid', " + Schema.SearchTokenizerSql + ")"

  private val InsertTriggerSql: String =
    "CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages BEGIN " +
      "INSERT INTO messages_fts(rowid, search_text) VALUES (new.rowid, new.search_text); END"

  private val DeleteTriggerSql: String =
    "CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages BEGIN " +
      "INSERT INTO messages_fts(messages_fts, rowid, search_text) " +
      "VALUES ('delete', old.rowid, old.search_text); END"

  private val BackfillBatchRows: Int = 500
  private val MarkerTarget: String = "messages"
  private val SelectMarker: String = "SELECT indexed_count FROM search_backfill WHERE target = ?"
  private val InsertMarker: String =
    "INSERT INTO search_backfill(target, indexed_count) VALUES (?, ?)"
  // A query on messages_fts reads the content table, so it lists every message.
  // messages_fts_docsize has one row per indexed rowid, so a resumed batch skips them.
  private val SelectMessageBatch: String =
    "SELECT m.rowid, m.body FROM messages m WHERE m.rowid > ? AND NOT EXISTS " +
      "(SELECT 1 FROM messages_fts_docsize d WHERE d.id = m.rowid) " +
      "ORDER BY m.rowid LIMIT " + BackfillBatchRows
  private val UpdateSearchText: String = "UPDATE messages SET search_text = ?2 WHERE rowid = ?1"
  private val InsertMessageFts: String =
    "INSERT INTO messages_fts(rowid, search_text) VALUES (?1, ?2)"

  private val log: Logger = LoggerFactory.getLogger("com.worxbend.vesper.message.MessageTables")

  private def createSearchIndex(sql: Sql): Unit =
    sql.update(MessagesFtsSql, _ => ())
    sql.update(InsertTriggerSql, _ => ())
    sql.update(DeleteTriggerSql, _ => ())
    ()

  private def indexMissing(store: Store): Option[Int] =
    if isDone(store) then None
    else
      val count = writeAll(store)
      markDone(store, count)
      Some(count)

  private def isDone(store: Store): Boolean =
    store.transact { sql =>
      Schema.ensureSearchBackfill(sql)
      sql.query(SelectMarker, statement => statement.setString(1, MarkerTarget), markerExists)
    }

  private def markerExists(rows: ResultSet): Boolean =
    rows.next()

  private def markDone(store: Store, count: Int): Unit =
    store.transact { sql =>
      val saved = sql.update(InsertMarker, statement => bindMarker(statement, count))
      if saved != 1 then throw IllegalStateException("Search backfill marker was not saved.")
    }

  private def bindMarker(statement: PreparedStatement, count: Int): Unit =
    statement.setString(1, MarkerTarget)
    statement.setInt(2, count)

  private def writeAll(store: Store): Int =
    writeFrom(store, 0L, 0)

  @tailrec
  private def writeFrom(store: Store, afterRowId: Long, done: Int): Int =
    val (lastRowId, written) = store.transact(sql => writeBatch(sql, afterRowId))
    if written == 0 then done
    else if lastRowId <= afterRowId then stuckBackfill(lastRowId)
    else writeFrom(store, lastRowId, done + written)

  private def stuckBackfill(lastRowId: Long): Nothing =
    throw IllegalStateException("Search backfill stopped at row " + lastRowId + ".")

  private def writeBatch(sql: Sql, afterRowId: Long): (Long, Int) =
    val rows = sql.query(SelectMessageBatch, statement => statement.setLong(1, afterRowId), readBatch)
    rows.foreach(row => indexRow(sql, row))
    (rows.lastOption.fold(afterRowId)(_.rowId), rows.length)

  private def indexRow(sql: Sql, row: IndexedBody): Unit =
    val plain = SearchText.from(row.body)
    sql.update(UpdateSearchText, statement => bindIndexed(statement, row.rowId, plain))
    sql.update(InsertMessageFts, statement => bindIndexed(statement, row.rowId, plain))
    ()

  private def bindIndexed(statement: PreparedStatement, rowId: Long, plain: String): Unit =
    statement.setLong(1, rowId)
    statement.setString(2, plain)

  private def readBatch(rows: ResultSet): Vector[IndexedBody] =
    readRows(rows, Nil).reverse.toVector

  @tailrec
  private def readRows(rows: ResultSet, loaded: List[IndexedBody]): List[IndexedBody] =
    if !rows.next() then loaded
    else readRows(rows, IndexedBody(rows.getLong(1), rows.getString(2)) :: loaded)

  private final case class IndexedBody(rowId: Long, body: String)
