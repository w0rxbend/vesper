package com.worxbend.vesper.message

import com.worxbend.vesper.Store

object DeletionTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(RequestsSql, _ => ())
      sql.update(PendingIndexSql, _ => ())
      ()
    }

  private val RequestsSql: String =
    "CREATE TABLE IF NOT EXISTS deletion_requests (" +
      "id TEXT PRIMARY KEY, " +
      "message_id TEXT NOT NULL REFERENCES messages(id), " +
      "requester_id TEXT NOT NULL REFERENCES accounts(id), " +
      "status TEXT NOT NULL CHECK (status IN ('pending', 'declined', 'cancelled')))"

  private val PendingIndexSql: String =
    "CREATE UNIQUE INDEX IF NOT EXISTS deletion_requests_one_pending " +
      "ON deletion_requests(message_id) WHERE status = 'pending'"
