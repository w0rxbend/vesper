package com.worxbend.vesper.file

import com.worxbend.vesper.Store

object UploadTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(TableSql, _ => ())
      sql.update(AccountIndexSql, _ => ())
      sql.update(TouchedIndexSql, _ => ())
      ()
    }

  private val TableSql: String =
    "CREATE TABLE IF NOT EXISTS uploads (" +
      "id TEXT PRIMARY KEY, " +
      "account_id TEXT NOT NULL REFERENCES accounts(id), " +
      "room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "original_name TEXT NOT NULL, " +
      "byte_size INTEGER NOT NULL CHECK (byte_size >= 0), " +
      "part_size INTEGER NOT NULL CHECK (part_size > 0), " +
      "storage_upload_id TEXT NOT NULL, " +
      "assembled INTEGER NOT NULL CHECK (assembled IN (0, 1)), " +
      "media_type TEXT NOT NULL, " +
      "created_at INTEGER NOT NULL, " +
      "touched_at INTEGER NOT NULL)"

  private val AccountIndexSql: String =
    "CREATE INDEX IF NOT EXISTS uploads_by_account ON uploads(account_id)"

  private val TouchedIndexSql: String =
    "CREATE INDEX IF NOT EXISTS uploads_by_touched ON uploads(touched_at)"
