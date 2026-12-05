package com.worxbend.vesper.room

import com.worxbend.vesper.Schema
import com.worxbend.vesper.Store

/** The per-account read markers. Created after the messages table, which the first fill reads. */
object ReadMarkerTables:
  def create(store: Store, nowMillis: Long): Unit =
    store.transact { sql =>
      val isNew = !Schema.hasTable(sql, "room_reads")
      sql.update(ReadsSql, _ => ())
      // Without this fill, every account on an upgraded database would see its
      // whole history as unread. Members who join later get their marker on joining.
      if isNew then sql.update(MarkEverythingReadSql, statement => statement.setLong(1, nowMillis))
      ()
    }

  // last_read_rowid orders markers and survives the marked message being deleted.
  private val ReadsSql: String =
    "CREATE TABLE IF NOT EXISTS room_reads (" +
      "account_id TEXT NOT NULL REFERENCES accounts(id), " +
      "room_id TEXT NOT NULL REFERENCES rooms(id), " +
      "last_read_message_id TEXT NOT NULL, " +
      "last_read_rowid INTEGER NOT NULL, " +
      "last_read_at INTEGER NOT NULL, " +
      "PRIMARY KEY (account_id, room_id))"

  private val MarkEverythingReadSql: String =
    "INSERT INTO room_reads(account_id, room_id, last_read_message_id, last_read_rowid, last_read_at) " +
      "SELECT m.account_id, m.room_id, x.id, x.rowid, ? FROM memberships m " +
      "JOIN messages x ON x.rowid = (SELECT MAX(rowid) FROM messages WHERE room_id = m.room_id)"
