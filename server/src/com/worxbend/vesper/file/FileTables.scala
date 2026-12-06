package com.worxbend.vesper.file

import java.sql.PreparedStatement
import java.sql.ResultSet
import scala.annotation.tailrec
import org.slf4j.Logger
import org.slf4j.LoggerFactory
import com.worxbend.vesper.Schema
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store

object FileTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      if needsStorageRebuild(sql) then rebuildFiles(sql)
      sql.update(filesTable("message_files"), _ => ())
      sql.update(MessageIndexSql, _ => ())
      createNameIndex(sql)
      ()
    }

  /**
   * File-name index and the triggers that follow message_files.
   * CREATE IF NOT EXISTS will not rebuild a virtual table that is already there.
   * rebuildFiles drops this index first, because a rebuilt message_files does not keep rowids.
   */
  def createNameIndex(sql: Sql): Unit =
    sql.update(NameFtsSql, _ => ())
    sql.update(InsertTriggerSql, _ => ())
    sql.update(DeleteTriggerSql, _ => ())
    ()

  /** Indexes file names written before file_names_fts existed. Runs once. */
  def backfill(store: Store): Unit =
    indexMissing(store).foreach(count => log.info(s"Backfilled $count file names into the search index"))

  private val RebuiltFiles: String = "message_files_rebuilt"

  // Disk bytes are named by the file id. storage_key stays empty until those bytes move.
  private val CopyFilesSql: String =
    "INSERT INTO " + RebuiltFiles + "(id, message_id, original_name, media_type, byte_size, storage, storage_key) " +
      "SELECT id, message_id, original_name, media_type, byte_size, 'disk', '' FROM message_files"

  private def filesTable(name: String): String =
    "CREATE TABLE IF NOT EXISTS " + name + " (" +
      "id TEXT PRIMARY KEY, " +
      "message_id TEXT NOT NULL REFERENCES messages(id), " +
      "original_name TEXT NOT NULL, " +
      "media_type TEXT NOT NULL, " +
      "byte_size INTEGER NOT NULL CHECK (byte_size >= 0), " +
      "storage TEXT NOT NULL DEFAULT 'disk' CHECK (storage IN ('disk', 's3')), " +
      "storage_key TEXT NOT NULL DEFAULT '')"

  /** SQLite cannot change a CHECK in place, so a capped or pre-storage table is copied. */
  private def needsStorageRebuild(sql: Sql): Boolean =
    val definition = Schema.tableDefinition(sql, "message_files")
    definition.nonEmpty && !definition.contains("storage TEXT")

  private def rebuildFiles(sql: Sql): Unit =
    dropNameIndex(sql)
    sql.update(filesTable(RebuiltFiles), _ => ())
    sql.update(CopyFilesSql, _ => ())
    sql.update("DROP TABLE message_files", _ => ())
    sql.update("ALTER TABLE " + RebuiltFiles + " RENAME TO message_files", _ => ())
    ()

  private def dropNameIndex(sql: Sql): Unit =
    sql.update("DROP TRIGGER IF EXISTS file_names_fts_insert", _ => ())
    sql.update("DROP TRIGGER IF EXISTS file_names_fts_delete", _ => ())
    sql.update("DROP TABLE IF EXISTS file_names_fts", _ => ())
    clearNameMarker(sql)

  private def clearNameMarker(sql: Sql): Unit =
    if Schema.hasTable(sql, "search_backfill") then
      sql.update(DeleteNameMarkerSql, _ => ())
      ()

  private val MessageIndexSql: String =
    "CREATE INDEX IF NOT EXISTS message_files_by_message ON message_files(message_id)"

  // Names only. The file row already holds original_name, so backfill inserts the index row.
  // An update does not fire the insert trigger.
  private val NameFtsSql: String =
    "CREATE VIRTUAL TABLE IF NOT EXISTS file_names_fts USING fts5(" +
      "original_name, content='message_files', content_rowid='rowid', " + Schema.SearchTokenizerSql + ")"

  private val InsertTriggerSql: String =
    "CREATE TRIGGER IF NOT EXISTS file_names_fts_insert AFTER INSERT ON message_files BEGIN " +
      "INSERT INTO file_names_fts(rowid, original_name) VALUES (new.rowid, new.original_name); END"

  private val DeleteTriggerSql: String =
    "CREATE TRIGGER IF NOT EXISTS file_names_fts_delete AFTER DELETE ON message_files BEGIN " +
      "INSERT INTO file_names_fts(file_names_fts, rowid, original_name) " +
      "VALUES ('delete', old.rowid, old.original_name); END"

  private val BackfillBatchRows: Int = 500
  private val MarkerTarget: String = "file_names"
  private val DeleteNameMarkerSql: String =
    "DELETE FROM search_backfill WHERE target = '" + MarkerTarget + "'"
  private val SelectMarker: String = "SELECT indexed_count FROM search_backfill WHERE target = ?"
  private val InsertMarker: String =
    "INSERT INTO search_backfill(target, indexed_count) VALUES (?, ?)"
  // A query on file_names_fts reads the content table, so it lists every file.
  // file_names_fts_docsize has one row per indexed rowid, so a resumed batch skips them.
  private val SelectNameBatch: String =
    "SELECT m.rowid, m.original_name FROM message_files m WHERE m.rowid > ? AND NOT EXISTS " +
      "(SELECT 1 FROM file_names_fts_docsize d WHERE d.id = m.rowid) " +
      "ORDER BY m.rowid LIMIT " + BackfillBatchRows
  private val InsertNameFts: String =
    "INSERT INTO file_names_fts(rowid, original_name) VALUES (?1, ?2)"

  private val log: Logger = LoggerFactory.getLogger("com.worxbend.vesper.file.FileTables")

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
      if saved != 1 then throw IllegalStateException("File name backfill marker was not saved.")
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
    throw IllegalStateException("File name backfill stopped at row " + lastRowId + ".")

  private def writeBatch(sql: Sql, afterRowId: Long): (Long, Int) =
    val rows = sql.query(SelectNameBatch, statement => statement.setLong(1, afterRowId), readBatch)
    rows.foreach(row => indexRow(sql, row))
    (rows.lastOption.fold(afterRowId)(_.rowId), rows.length)

  private def indexRow(sql: Sql, row: IndexedName): Unit =
    sql.update(InsertNameFts, statement => bindIndexed(statement, row.rowId, row.name))
    ()

  private def bindIndexed(statement: PreparedStatement, rowId: Long, name: String): Unit =
    statement.setLong(1, rowId)
    statement.setString(2, name)

  private def readBatch(rows: ResultSet): Vector[IndexedName] =
    readRows(rows, Nil).reverse.toVector

  @tailrec
  private def readRows(rows: ResultSet, loaded: List[IndexedName]): List[IndexedName] =
    if !rows.next() then loaded
    else readRows(rows, IndexedName(rows.getLong(1), rows.getString(2)) :: loaded)

  private final case class IndexedName(rowId: Long, name: String)
