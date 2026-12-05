package com.worxbend.vesper.account

import com.worxbend.vesper.Schema
import com.worxbend.vesper.Store

object AccountTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(AccountsSql, _ => ())
      // Profile columns added in round 2; older databases get them here.
      Schema.addColumnIfMissing(sql, "accounts", "avatar_file_id", "TEXT")
      Schema.addColumnIfMissing(sql, "accounts", "avatar_media_type", "TEXT")
      Schema.addColumnIfMissing(sql, "accounts", "status", StatusColumn)
      Schema.addColumnIfMissing(sql, "accounts", "status_text", "TEXT NOT NULL DEFAULT ''")
      Schema.addColumnIfMissing(sql, "accounts", "accent", AccentColumn)
      sql.update(SettingsSql, _ => ())
      sql.update(SessionsSql, _ => ())
      sql.update(AttemptsSql, _ => ())
      sql.update(AttemptsIndexSql, _ => ())
      ()
    }

  private val StatusColumn: String =
    "TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'idle', 'dnd', 'invisible'))"

  private val AccentColumn: String =
    "TEXT NOT NULL DEFAULT '" + AccountFields.DefaultAccent + "'"

  private val AccountsSql: String =
    "CREATE TABLE IF NOT EXISTS accounts (" +
      "id TEXT PRIMARY KEY, " +
      "email TEXT NOT NULL UNIQUE, " +
      "password_hash TEXT NOT NULL, " +
      "handle TEXT NOT NULL UNIQUE, " +
      "display_name TEXT NOT NULL, " +
      "avatar_file_id TEXT, " +
      "avatar_media_type TEXT, " +
      "status " + StatusColumn + ", " +
      "status_text TEXT NOT NULL DEFAULT '', " +
      "accent " + AccentColumn + ")"

  // One settings document per account; `version` counts writes for optimistic concurrency.
  private val SettingsSql: String =
    "CREATE TABLE IF NOT EXISTS account_settings (" +
      "account_id TEXT PRIMARY KEY REFERENCES accounts(id), " +
      "version INTEGER NOT NULL, " +
      "document TEXT NOT NULL)"

  private val SessionsSql: String =
    "CREATE TABLE IF NOT EXISTS sessions (" +
      "token_hash TEXT PRIMARY KEY, " +
      "account_id TEXT NOT NULL REFERENCES accounts(id), " +
      "expires_at INTEGER NOT NULL)"

  private val AttemptsSql: String =
    "CREATE TABLE IF NOT EXISTS registration_attempts (" +
      "id INTEGER PRIMARY KEY AUTOINCREMENT, " +
      "client_address TEXT NOT NULL, " +
      "attempted_at INTEGER NOT NULL)"

  private val AttemptsIndexSql: String =
    "CREATE INDEX IF NOT EXISTS registration_attempts_by_address " +
      "ON registration_attempts(client_address, attempted_at)"
