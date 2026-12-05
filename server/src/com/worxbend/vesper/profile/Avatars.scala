package com.worxbend.vesper.profile

import java.sql.PreparedStatement
import java.sql.ResultSet

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountVisibility

/** An avatar as stored: the file id it is saved under (also its ETag) and its sniffed media type. */
final case class StoredAvatar(fileId: String, mediaType: String)

/** The avatar rows on accounts. The bytes live in FileDisk under the file id. */
final class Avatars(store: Store):
  /** Points the account at a new avatar file and returns the file it replaced, for the caller to delete. */
  def replace(accountId: AccountId, avatar: StoredAvatar): Option[String] =
    store.transact { sql =>
      val previous = currentFileId(sql, accountId)
      sql.update(SetAvatar, statement => bindAvatar(statement, accountId, Some(avatar)))
      previous
    }

  /** Removes the account's avatar and returns the file it pointed at, for the caller to delete. */
  def clear(accountId: AccountId): Option[String] =
    store.transact { sql =>
      val previous = currentFileId(sql, accountId)
      sql.update(SetAvatar, statement => bindAvatar(statement, accountId, None))
      previous
    }

  /** The avatar of `targetId` when it has one and `viewerId` may see it (see AccountVisibility). */
  def visible(viewerId: AccountId, targetId: AccountId): Option[StoredAvatar] =
    store.read { sql =>
      if !AccountVisibility.canSee(sql, viewerId, targetId) then None
      else sql.query(SelectAvatar, statement => statement.setString(1, targetId.text), readAvatar)
    }

  private val SelectAvatar: String =
    "SELECT avatar_file_id, avatar_media_type FROM accounts WHERE id = ? AND avatar_file_id IS NOT NULL"
  private val SetAvatar: String =
    "UPDATE accounts SET avatar_file_id = ?, avatar_media_type = ? WHERE id = ?"

  private def currentFileId(sql: Sql, accountId: AccountId): Option[String] =
    sql.query(SelectAvatar, statement => statement.setString(1, accountId.text), readAvatar).map(_.fileId)

  private def readAvatar(rows: ResultSet): Option[StoredAvatar] =
    if !rows.next() then None else Some(StoredAvatar(rows.getString(1), rows.getString(2)))

  private def bindAvatar(statement: PreparedStatement, accountId: AccountId, avatar: Option[StoredAvatar]): Unit =
    statement.setString(1, avatar.map(_.fileId).orNull)
    statement.setString(2, avatar.map(_.mediaType).orNull)
    statement.setString(3, accountId.text)
