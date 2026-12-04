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
      ()
    }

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
