package com.worxbend.vesper.contact

import com.worxbend.vesper.Store

object ContactTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(RequestsSql, _ => ())
      sql.update(PendingIndexSql, _ => ())
      sql.update(ContactsSql, _ => ())
      sql.update(ContactsByHighSql, _ => ())
      sql.update(SendsSql, _ => ())
      sql.update(SendsIndexSql, _ => ())
      sql.update(BookmarksSql, _ => ())
      sql.update(AccountBookmarkIndexSql, _ => ())
      sql.update(RoomBookmarkIndexSql, _ => ())
      ()
    }

  private val RequestsSql: String =
    "CREATE TABLE IF NOT EXISTS contact_requests (" +
      "id TEXT PRIMARY KEY, " +
      "from_id TEXT NOT NULL REFERENCES accounts(id), " +
      "to_id TEXT NOT NULL REFERENCES accounts(id), " +
      "status TEXT NOT NULL CHECK (status IN ('pending', 'declined')))"

  private val PendingIndexSql: String =
    "CREATE UNIQUE INDEX IF NOT EXISTS contact_requests_one_pending " +
      "ON contact_requests(from_id, to_id) WHERE status = 'pending'"

  private val ContactsSql: String =
    "CREATE TABLE IF NOT EXISTS contacts (" +
      "account_low TEXT NOT NULL REFERENCES accounts(id), " +
      "account_high TEXT NOT NULL REFERENCES accounts(id), " +
      "PRIMARY KEY (account_low, account_high), " +
      "CHECK (account_low < account_high))"

  // The primary key serves lookups by account_low; contact lists and presence also look up by account_high.
  private val ContactsByHighSql: String =
    "CREATE INDEX IF NOT EXISTS contacts_by_high ON contacts(account_high)"

  private val SendsSql: String =
    "CREATE TABLE IF NOT EXISTS contact_request_sends (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, " +
      "from_id TEXT NOT NULL REFERENCES accounts(id), " +
      "sent_at INTEGER NOT NULL)"

  private val SendsIndexSql: String =
    "CREATE INDEX IF NOT EXISTS contact_request_sends_by_account " +
      "ON contact_request_sends(from_id, sent_at)"

  private val BookmarksSql: String =
    "CREATE TABLE IF NOT EXISTS bookmarks (" +
      "id TEXT PRIMARY KEY, " +
      "owner_id TEXT NOT NULL REFERENCES accounts(id), " +
      "account_id TEXT REFERENCES accounts(id), " +
      "room_id TEXT, " +
      "CHECK ((account_id IS NOT NULL AND room_id IS NULL) OR " +
      "(account_id IS NULL AND room_id IS NOT NULL)))"

  private val AccountBookmarkIndexSql: String =
    "CREATE UNIQUE INDEX IF NOT EXISTS bookmarks_one_account " +
      "ON bookmarks(owner_id, account_id) WHERE account_id IS NOT NULL"

  private val RoomBookmarkIndexSql: String =
    "CREATE UNIQUE INDEX IF NOT EXISTS bookmarks_one_room " +
      "ON bookmarks(owner_id, room_id) WHERE room_id IS NOT NULL"
