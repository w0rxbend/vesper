package com.worxbend.vesper.account

import com.worxbend.vesper.Store

object AccountTables:
  def create(store: Store): Unit =
    store.transact { sql =>
      sql.update(AccountsSql, _ => ())
      sql.update(SessionsSql, _ => ())
      sql.update(AttemptsSql, _ => ())
      sql.update(AttemptsIndexSql, _ => ())
      ()
    }

  private val AccountsSql: String =
    "CREATE TABLE IF NOT EXISTS accounts (" +
      "id TEXT PRIMARY KEY, " +
      "email TEXT NOT NULL UNIQUE, " +
      "password_hash TEXT NOT NULL, " +
      "handle TEXT NOT NULL UNIQUE, " +
      "display_name TEXT NOT NULL)"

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
