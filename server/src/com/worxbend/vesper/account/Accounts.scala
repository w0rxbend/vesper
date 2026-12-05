package com.worxbend.vesper.account

import java.security.SecureRandom
import java.sql.PreparedStatement
import java.sql.ResultSet
import java.sql.SQLException
import java.util.Locale
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store

final class Accounts(store: Store, random: SecureRandom):
  def beginRegistration(clientAddress: String, nowMillis: Long): Either[AccountRefusal, Unit] =
    if recordAttempt(clientAddress, nowMillis) then Left(AccountRefusal.Limited) else Right(())

  def insert(registration: Registration, accountId: AccountId): Either[AccountRefusal, Account] =
    val passwordHash = PasswordHasher.phc(registration.password, newSalt())
    writeAccount(registration, accountId, passwordHash)

  def authenticate(email: String, password: String): Either[AccountRefusal, Account] =
    storedLogin(email.toLowerCase(Locale.ROOT)) match
      case Some(login) => acceptPassword(password, login)
      case None => denyUnknown(password)

  /** The account with its profile, or None when the id is unknown. */
  def view(accountId: AccountId): Option[AccountView] =
    store.read(sql => loadView(sql, accountId))

  /** Applies the fields `edit` sets and leaves the others as stored. */
  def updateProfile(accountId: AccountId, edit: ProfileEdit): Either[AccountRefusal, AccountView] =
    store.transact { sql =>
      val updated = sql.update(UpdateProfile, statement => bindEdit(statement, edit, accountId))
      if updated == 1 then loadView(sql, accountId).toRight(AccountRefusal.Unauthenticated)
      else Left(AccountRefusal.Unauthenticated)
    }

  private val AttemptCap: Int = 5
  private val HourMillis: Long = 3600000L
  private val SqliteConstraint: Int = 19
  private val SqliteConstraintUnique: Int = 2067

  private val InsertAccount: String =
    "INSERT INTO accounts(id, email, password_hash, handle, display_name) VALUES (?, ?, ?, ?, ?)"
  private val SelectLogin: String =
    "SELECT id, email, handle, display_name, password_hash FROM accounts WHERE email = ?"
  private val SelectAccount: String =
    "SELECT id, email, handle, display_name FROM accounts WHERE id = ?"
  private val SelectView: String =
    "SELECT id, email, handle, display_name, status, status_text, accent, avatar_file_id FROM accounts WHERE id = ?"
  // A NULL parameter keeps the stored value, so one statement serves every subset of fields.
  private val UpdateProfile: String =
    "UPDATE accounts SET display_name = COALESCE(?, display_name), status_text = COALESCE(?, status_text), " +
      "status = COALESCE(?, status), accent = COALESCE(?, accent) WHERE id = ?"
  private val DeleteOldAttempts: String =
    "DELETE FROM registration_attempts WHERE attempted_at <= ?"
  private val InsertAttempt: String =
    "INSERT INTO registration_attempts(client_address, attempted_at) VALUES (?, ?)"
  private val CountAttempts: String =
    "SELECT COUNT(*) FROM registration_attempts WHERE client_address = ? AND attempted_at > ?"

  private def recordAttempt(clientAddress: String, nowMillis: Long): Boolean =
    store.transact { sql =>
      forgetOldAttempts(sql, nowMillis)
      insertAttempt(sql, clientAddress, nowMillis)
      attemptCount(sql, clientAddress, nowMillis) > AttemptCap
    }

  private def forgetOldAttempts(sql: Sql, nowMillis: Long): Unit =
    sql.update(DeleteOldAttempts, statement => statement.setLong(1, windowStart(nowMillis)))
    ()

  private def insertAttempt(sql: Sql, clientAddress: String, nowMillis: Long): Unit =
    sql.update(InsertAttempt, statement => bindAttempt(statement, clientAddress, nowMillis))
    ()

  private def attemptCount(sql: Sql, clientAddress: String, nowMillis: Long): Long =
    sql.query(CountAttempts, statement => bindCount(statement, clientAddress, nowMillis), readCount)

  private def bindAttempt(statement: PreparedStatement, clientAddress: String, nowMillis: Long): Unit =
    statement.setString(1, clientAddress)
    statement.setLong(2, nowMillis)

  private def bindCount(statement: PreparedStatement, clientAddress: String, nowMillis: Long): Unit =
    statement.setString(1, clientAddress)
    statement.setLong(2, windowStart(nowMillis))

  private def windowStart(nowMillis: Long): Long =
    nowMillis - HourMillis

  private def readCount(rows: ResultSet): Long =
    if rows.next() then rows.getLong(1) else 0L

  private def writeAccount(
    registration: Registration,
    accountId: AccountId,
    passwordHash: String,
  ): Either[AccountRefusal, Account] =
    try
      store.transact { sql =>
        sql.update(InsertAccount, statement => bindAccount(statement, registration, accountId, passwordHash))
        ()
      }
      Right(Account(accountId, registration.email, registration.handle, registration.displayName))
    catch
      case failure: SQLException if isUnique(failure) => Left(conflict(failure))

  private def bindAccount(
    statement: PreparedStatement,
    registration: Registration,
    accountId: AccountId,
    passwordHash: String,
  ): Unit =
    statement.setString(1, accountId.text)
    statement.setString(2, registration.email)
    statement.setString(3, passwordHash)
    statement.setString(4, registration.handle)
    statement.setString(5, registration.displayName)

  private def isUnique(failure: SQLException): Boolean =
    val code = failure.getErrorCode
    code == SqliteConstraint || code == SqliteConstraintUnique

  private def conflict(failure: SQLException): AccountRefusal =
    val detail = sqlMessage(failure)
    if detail.contains("accounts.handle") then AccountRefusal.Conflict("Handle is already registered.")
    else if detail.contains("accounts.email") then AccountRefusal.Conflict("Email is already registered.")
    else throw failure

  // JDBC returns null when the driver has no message.
  private def sqlMessage(failure: SQLException): String =
    val message = failure.getMessage
    if message == null then "" else message

  private def storedLogin(email: String): Option[StoredLogin] =
    store.transact { sql =>
      sql.query(SelectLogin, statement => statement.setString(1, email), readLogin)
    }

  private def readLogin(rows: ResultSet): Option[StoredLogin] =
    if !rows.next() then None
    else Some(new StoredLogin(readAccount(rows), rows.getString(5)))

  private def acceptPassword(password: String, login: StoredLogin): Either[AccountRefusal, Account] =
    if PasswordHasher.matches(password, login.passwordHash) then Right(login.account)
    else Left(AccountRefusal.Denied)

  // Hash anyway so a missing email does not return faster than a wrong password.
  private def denyUnknown(password: String): Either[AccountRefusal, Account] =
    if PasswordHasher.matchesUnknown(password) then Left(AccountRefusal.Denied)
    else Left(AccountRefusal.Denied)

  private def loadView(sql: Sql, accountId: AccountId): Option[AccountView] =
    sql.query(SelectView, statement => statement.setString(1, accountId.text), readView)

  private def readView(rows: ResultSet): Option[AccountView] =
    if !rows.next() then None
    else Some(AccountView(readAccount(rows), readProfile(rows)))

  private def readProfile(rows: ResultSet): Profile =
    Profile(AccountStatus.stored(rows.getString(5)), rows.getString(6), rows.getString(7), Option(rows.getString(8)))

  private def readAccount(rows: ResultSet): Account =
    Account(AccountId(rows.getString(1)), rows.getString(2), rows.getString(3), rows.getString(4))

  private def bindEdit(statement: PreparedStatement, edit: ProfileEdit, accountId: AccountId): Unit =
    statement.setString(1, edit.displayName.orNull)
    statement.setString(2, edit.statusText.orNull)
    statement.setString(3, edit.status.map(AccountStatus.text).orNull)
    statement.setString(4, edit.accent.orNull)
    statement.setString(5, accountId.text)

  private def newSalt(): Array[Byte] =
    val salt = new Array[Byte](PasswordHasher.SaltByteCount)
    random.nextBytes(salt)
    salt

  private final class StoredLogin(val account: Account, val passwordHash: String)
