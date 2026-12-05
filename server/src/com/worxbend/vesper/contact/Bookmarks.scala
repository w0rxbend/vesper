package com.worxbend.vesper.contact

import java.sql.PreparedStatement
import java.sql.ResultSet
import scala.annotation.tailrec
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountSearch
import com.worxbend.vesper.account.AccountVisibility
import com.worxbend.vesper.profile.SettingsDocument

final class Bookmarks(store: Store, accounts: AccountSearch):
  def addAccount(
    ownerId: AccountId,
    accountId: AccountId,
    bookmarkId: String,
  ): Either[ContactRefusal, Bookmark] =
    if ownerId == accountId then Left(ContactRefusal.Invalid(ContactRefusal.SelfBookmark))
    else if !accounts.exists(accountId) then Left(ContactRefusal.Invalid(ContactRefusal.UnknownAccount))
    else store.transact(sql => storeAccount(sql, ownerId, accountId, bookmarkId))

  def addRoom(ownerId: AccountId, roomId: String, bookmarkId: String): Either[ContactRefusal, Bookmark] =
    store.transact { sql =>
      if isMember(sql, ownerId, roomId) then storeRoom(sql, ownerId, roomId, bookmarkId)
      else Left(ContactRefusal.Denied)
    }

  def remove(ownerId: AccountId, bookmarkId: String): Either[ContactRefusal, Unit] =
    val deleted = store.transact(sql => deleteOwned(sql, ownerId, bookmarkId))
    if deleted == 1 then Right(()) else Left(ContactRefusal.Denied)

  def listed(ownerId: AccountId): Vector[ListedBookmark] =
    store.read(sql => accountPins(sql, ownerId) ++ roomPins(sql, ownerId))

  private val SelectAccountBookmark: String =
    "SELECT id, account_id FROM bookmarks WHERE owner_id = ? AND account_id = ?"
  private val SelectRoomBookmark: String =
    "SELECT id, room_id FROM bookmarks WHERE owner_id = ? AND room_id = ?"
  private val InsertAccountBookmark: String =
    "INSERT INTO bookmarks(id, owner_id, account_id, room_id) VALUES (?, ?, ?, NULL)"
  private val InsertRoomBookmark: String =
    "INSERT INTO bookmarks(id, owner_id, account_id, room_id) VALUES (?, ?, NULL, ?)"
  private val DeleteBookmark: String =
    "DELETE FROM bookmarks WHERE id = ? AND owner_id = ?"
  private val CountMembership: String =
    "SELECT COUNT(*) FROM memberships WHERE room_id = ? AND account_id = ?"
  // min/max put the two ids in the stored pair order of contacts and direct rooms.
  private val SelectAccountPins: String =
    "SELECT b.id, a.id, a.handle, a.display_name, " + AccountVisibility.avatarSql("?1", "a") + ", " +
      "a.status, a.status_text, " +
      SettingsDocument.showStatusSql("a.id") + ", " +
      "EXISTS (SELECT 1 FROM contacts c WHERE c.account_low = min(a.id, ?1) AND c.account_high = max(a.id, ?1)), " +
      "(SELECT r.id FROM rooms r WHERE r.direct = 1 AND r.pair_low = min(a.id, ?1) AND r.pair_high = max(a.id, ?1)) " +
      "FROM bookmarks AS b JOIN accounts AS a ON a.id = b.account_id " +
      "WHERE b.owner_id = ?1 AND b.account_id IS NOT NULL ORDER BY a.handle, b.id"
  private val SelectRoomPins: String =
    "SELECT b.id, b.room_id, r.direct, r.name, (" +
      "SELECT a.display_name FROM memberships AS m JOIN accounts AS a ON a.id = m.account_id " +
      "WHERE m.room_id = b.room_id AND m.account_id <> ? ORDER BY a.id LIMIT 1) " +
      "FROM bookmarks AS b JOIN rooms AS r ON r.id = b.room_id " +
      "WHERE b.owner_id = ? AND b.room_id IS NOT NULL ORDER BY b.id"
  private val RoomNameLimit: Int = 60

  private def storeAccount(
    sql: Sql,
    ownerId: AccountId,
    accountId: AccountId,
    bookmarkId: String,
  ): Either[ContactRefusal, Bookmark] =
    existingAccount(sql, ownerId, accountId) match
      case Some(found) => Right(found)
      case None => Right(insertAccount(sql, ownerId, accountId, bookmarkId))

  private def storeRoom(
    sql: Sql,
    ownerId: AccountId,
    roomId: String,
    bookmarkId: String,
  ): Either[ContactRefusal, Bookmark] =
    existingRoom(sql, ownerId, roomId) match
      case Some(found) => Right(found)
      case None => Right(insertRoom(sql, ownerId, roomId, bookmarkId))

  private def existingAccount(sql: Sql, ownerId: AccountId, accountId: AccountId): Option[Bookmark] =
    sql.query(SelectAccountBookmark, statement => bindOwnerAccount(statement, ownerId, accountId), readAccount)

  private def existingRoom(sql: Sql, ownerId: AccountId, roomId: String): Option[Bookmark] =
    sql.query(SelectRoomBookmark, statement => bindOwnerRoom(statement, ownerId, roomId), readRoom)

  private def insertAccount(
    sql: Sql,
    ownerId: AccountId,
    accountId: AccountId,
    bookmarkId: String,
  ): Bookmark =
    sql.update(InsertAccountBookmark, statement => bindAccountInsert(statement, ownerId, accountId, bookmarkId))
    Bookmark.OnAccount(bookmarkId, accountId)

  private def insertRoom(sql: Sql, ownerId: AccountId, roomId: String, bookmarkId: String): Bookmark =
    sql.update(InsertRoomBookmark, statement => bindRoomInsert(statement, ownerId, roomId, bookmarkId))
    Bookmark.OnRoom(bookmarkId, roomId)

  private def deleteOwned(sql: Sql, ownerId: AccountId, bookmarkId: String): Int =
    sql.update(DeleteBookmark, statement => bindDelete(statement, ownerId, bookmarkId))

  private def isMember(sql: Sql, accountId: AccountId, roomId: String): Boolean =
    sql.query(CountMembership, statement => bindMembership(statement, accountId, roomId), readCount) > 0L

  private def bindOwnerAccount(statement: PreparedStatement, ownerId: AccountId, accountId: AccountId): Unit =
    statement.setString(1, ownerId.text)
    statement.setString(2, accountId.text)

  private def bindOwnerRoom(statement: PreparedStatement, ownerId: AccountId, roomId: String): Unit =
    statement.setString(1, ownerId.text)
    statement.setString(2, roomId)

  private def bindAccountInsert(
    statement: PreparedStatement,
    ownerId: AccountId,
    accountId: AccountId,
    bookmarkId: String,
  ): Unit =
    statement.setString(1, bookmarkId)
    statement.setString(2, ownerId.text)
    statement.setString(3, accountId.text)

  private def bindRoomInsert(
    statement: PreparedStatement,
    ownerId: AccountId,
    roomId: String,
    bookmarkId: String,
  ): Unit =
    statement.setString(1, bookmarkId)
    statement.setString(2, ownerId.text)
    statement.setString(3, roomId)

  private def bindDelete(statement: PreparedStatement, ownerId: AccountId, bookmarkId: String): Unit =
    statement.setString(1, bookmarkId)
    statement.setString(2, ownerId.text)

  private def bindMembership(statement: PreparedStatement, accountId: AccountId, roomId: String): Unit =
    statement.setString(1, roomId)
    statement.setString(2, accountId.text)

  private def readAccount(rows: ResultSet): Option[Bookmark] =
    if !rows.next() then None
    else Some(Bookmark.OnAccount(rows.getString(1), AccountId(rows.getString(2))))

  private def readRoom(rows: ResultSet): Option[Bookmark] =
    if !rows.next() then None else Some(Bookmark.OnRoom(rows.getString(1), rows.getString(2)))

  private def readCount(rows: ResultSet): Long =
    if rows.next() then rows.getLong(1) else 0L

  private def accountPins(sql: Sql, ownerId: AccountId): Vector[ListedBookmark] =
    sql.query(SelectAccountPins, statement => bindOwner(statement, ownerId), collectAccountPins)

  private def roomPins(sql: Sql, ownerId: AccountId): Vector[ListedBookmark] =
    sql.query(SelectRoomPins, statement => bindRoomList(statement, ownerId), collectRoomPins)

  private def bindOwner(statement: PreparedStatement, ownerId: AccountId): Unit =
    statement.setString(1, ownerId.text)

  private def bindRoomList(statement: PreparedStatement, ownerId: AccountId): Unit =
    statement.setString(1, ownerId.text)
    statement.setString(2, ownerId.text)

  private def collectAccountPins(rows: ResultSet): Vector[ListedBookmark] =
    reversePins(rows, Nil, accountPin).reverse.toVector

  private def collectRoomPins(rows: ResultSet): Vector[ListedBookmark] =
    reversePins(rows, Nil, roomPin).reverse.toVector

  @tailrec
  private def reversePins(
    rows: ResultSet,
    found: List[ListedBookmark],
    read: ResultSet => ListedBookmark,
  ): List[ListedBookmark] =
    if !rows.next() then found else reversePins(rows, read(rows) :: found, read)

  private def accountPin(rows: ResultSet): ListedBookmark =
    val isContact = rows.getInt(9) == 1
    ListedBookmark.OnAccount(rows.getString(1), ContactCard.from(rows, 2), isContact, Option(rows.getString(10)))

  private def roomPin(rows: ResultSet): ListedBookmark =
    ListedBookmark.OnRoom(rows.getString(1), rows.getString(2), shownName(rows))

  private def shownName(rows: ResultSet): Option[String] =
    if rows.getInt(3) == 1 then keptName(optionalText(rows, 5)) else keptName(Some(rows.getString(4)))

  private def optionalText(rows: ResultSet, column: Int): Option[String] =
    val text = rows.getString(column)
    if rows.wasNull then None else Some(text)

  private def keptName(raw: Option[String]): Option[String] =
    raw.filter(name => name.nonEmpty && name.length <= RoomNameLimit)

private[contact] enum ListedBookmark:
  /** `person` carries presence inputs; they are shown only when `isContact`. */
  case OnAccount(id: String, person: ContactCard, isContact: Boolean, directRoomId: Option[String])
  case OnRoom(id: String, roomId: String, name: Option[String])
