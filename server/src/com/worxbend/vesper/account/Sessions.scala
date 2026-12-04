package com.worxbend.vesper.account

import java.security.SecureRandom
import java.sql.PreparedStatement
import java.sql.ResultSet
import java.util.HexFormat
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store

object Sessions:
  val LifetimeSeconds: Long = 1209600L
  val LifetimeMillis: Long = LifetimeSeconds * 1000L

final class Sessions(store: Store, random: SecureRandom):
  def open(accountId: AccountId, nowMillis: Long): String =
    val rawToken = newToken()
    val expiresAt = nowMillis + Sessions.LifetimeMillis
    store.transact { sql =>
      sql.update(InsertSession, statement => bindSession(statement, rawToken, accountId, expiresAt))
      ()
    }
    rawToken

  /** Read-only lookup; expired rows are removed by `purgeExpired`, not on the request path. */
  def account(rawToken: String, nowMillis: Long): Either[AccountRefusal, Account] =
    val tokenHash = TokenHash.of(rawToken)
    store.read(sql => active(sql, tokenHash, nowMillis)) match
      case Some(found) => Right(found)
      case None => Left(AccountRefusal.Unauthenticated)

  def purgeExpired(nowMillis: Long): Int =
    store.transact(sql => sql.update(DeleteExpired, statement => statement.setLong(1, nowMillis)))

  def close(rawToken: String): Either[AccountRefusal, Unit] =
    val deleted = store.transact { sql =>
      sql.update(DeleteSession, statement => statement.setString(1, TokenHash.of(rawToken)))
    }
    if deleted == 1 then Right(()) else Left(AccountRefusal.Unauthenticated)

  private val TokenByteCount: Int = 32
  private val InsertSession: String =
    "INSERT INTO sessions(token_hash, account_id, expires_at) VALUES (?, ?, ?)"
  private val DeleteSession: String =
    "DELETE FROM sessions WHERE token_hash = ?"
  private val DeleteExpired: String =
    "DELETE FROM sessions WHERE expires_at <= ?"
  private val SelectActive: String =
    "SELECT a.id, a.email, a.handle, a.display_name FROM sessions s " +
      "JOIN accounts a ON a.id = s.account_id " +
      "WHERE s.token_hash = ? AND s.expires_at > ?"

  private def bindSession(
    statement: PreparedStatement,
    rawToken: String,
    accountId: AccountId,
    expiresAt: Long,
  ): Unit =
    statement.setString(1, TokenHash.of(rawToken))
    statement.setString(2, accountId.text)
    statement.setLong(3, expiresAt)

  private def active(sql: Sql, tokenHash: String, nowMillis: Long): Option[Account] =
    sql.query(SelectActive, statement => bindActive(statement, tokenHash, nowMillis), readAccount)

  private def bindActive(statement: PreparedStatement, tokenHash: String, nowMillis: Long): Unit =
    statement.setString(1, tokenHash)
    statement.setLong(2, nowMillis)

  private def readAccount(rows: ResultSet): Option[Account] =
    if !rows.next() then None
    else Some(Account(AccountId(rows.getString(1)), rows.getString(2), rows.getString(3), rows.getString(4)))

  private def newToken(): String =
    val bytes = new Array[Byte](TokenByteCount)
    random.nextBytes(bytes)
    HexFormat.of().formatHex(bytes)
