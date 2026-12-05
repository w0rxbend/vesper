package com.worxbend.vesper.profile

import java.sql.PreparedStatement
import java.sql.ResultSet

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId

/** A settings document and the number of writes that produced it (0: never written, defaults). */
final case class StoredSettings(version: Long, document: ujson.Obj)

/** The per-account settings document, written with optimistic concurrency. */
final class Settings(store: Store):
  def read(accountId: AccountId): StoredSettings =
    store.read(sql => current(sql, accountId))

  /**
   * Stores `document` when `expectedVersion` is the stored version and returns the
   * new version. A stale version changes nothing and returns the current copy as Left.
   * The single writer connection serializes writes, so the check and the write
   * cannot interleave with another write.
   */
  def write(accountId: AccountId, expectedVersion: Long, document: ujson.Obj): Either[StoredSettings, StoredSettings] =
    store.transact { sql =>
      val stored = current(sql, accountId)
      if stored.version != expectedVersion then Left(stored)
      else
        val next = StoredSettings(expectedVersion + 1, document)
        sql.update(UpsertSettings, statement => bindWrite(statement, accountId, next))
        Right(next)
    }

  private val SelectSettings: String =
    "SELECT version, document FROM account_settings WHERE account_id = ?"
  private val UpsertSettings: String =
    "INSERT INTO account_settings(account_id, version, document) VALUES (?, ?, ?) " +
      "ON CONFLICT(account_id) DO UPDATE SET version = excluded.version, document = excluded.document"

  private def current(sql: Sql, accountId: AccountId): StoredSettings =
    sql.query(SelectSettings, statement => statement.setString(1, accountId.text), readStored)

  private def readStored(rows: ResultSet): StoredSettings =
    if !rows.next() then StoredSettings(0L, SettingsDocument.defaults)
    else StoredSettings(rows.getLong(1), ujson.read(rows.getString(2)).obj)

  private def bindWrite(statement: PreparedStatement, accountId: AccountId, next: StoredSettings): Unit =
    statement.setString(1, accountId.text)
    statement.setLong(2, next.version)
    statement.setString(3, next.document.render())
