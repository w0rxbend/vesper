package com.worxbend.vesper.file

import com.worxbend.vesper.Store

object FileTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(FilesSql, _ => ())
      sql.update(MessageIndexSql, _ => ())
      ()
    }

  private val FilesSql: String =
    "CREATE TABLE IF NOT EXISTS message_files (" +
      "id TEXT PRIMARY KEY, " +
      "message_id TEXT NOT NULL REFERENCES messages(id), " +
      "original_name TEXT NOT NULL, " +
      "media_type TEXT NOT NULL, " +
      "byte_size INTEGER NOT NULL CHECK (byte_size >= 0 AND byte_size <= " + FileLimits.MaxFileBytes + "))"

  private val MessageIndexSql: String =
    "CREATE INDEX IF NOT EXISTS message_files_by_message ON message_files(message_id)"
