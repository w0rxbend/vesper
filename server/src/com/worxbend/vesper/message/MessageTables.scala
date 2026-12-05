package com.worxbend.vesper.message

import com.worxbend.vesper.Schema
import com.worxbend.vesper.Store

object MessageTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(MessagesSql, _ => ())
      // Databases from before created_at existed get the column; old rows read as 0.
      Schema.addColumnIfMissing(sql, "messages", "created_at", "INTEGER NOT NULL DEFAULT 0")
      sql.update(RoomIndexSql, _ => ())
      sql.update(DeletionsSql, _ => ())
      sql.update(DeletionsByRoomSql, _ => ())
      sql.update(SequenceSql, _ => ())
      sql.update(SeedSequenceSql, _ => ())
      ()
    }

  /** Drops tombstones older than `TombstoneKeepMillis`; a cache older than that reloads the room. */
  def purgeTombstones(store: Store, nowMillis: Long): Int =
    store.transact { sql =>
      sql.update(PurgeDeletionsSql, statement => statement.setLong(1, nowMillis - TombstoneKeepMillis))
    }

  val TombstoneKeepMillis: Long = 30L * 24L * 60L * 60L * 1000L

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
      "UNIQUE (author_id, client_message_id))"

  private val RoomIndexSql: String =
    "CREATE INDEX IF NOT EXISTS messages_by_room ON messages(room_id)"
