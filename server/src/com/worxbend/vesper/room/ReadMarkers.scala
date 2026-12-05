package com.worxbend.vesper.room

import java.sql.PreparedStatement
import java.sql.ResultSet

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.MessageId

/** Server-side read markers: the newest message each account has seen in each room. */
final class ReadMarkers(store: Store, rooms: Rooms):
  /**
   * Moves the marker to `messageId` when that message is newer than the stored
   * one. Answers whether it moved; an older or equal message leaves it in place.
   */
  def mark(accountId: AccountId, roomId: RoomId, messageId: MessageId, nowMillis: Long): Either[RoomRefusal, Boolean] =
    store.transact { sql =>
      if !rooms.isMember(sql, roomId, accountId) then Left(RoomRefusal.Denied)
      else
        rowIdIn(sql, roomId, messageId) match
          case None => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))
          case Some(rowId) => Right(movedForward(sql, new Marker(accountId, roomId, messageId, rowId, nowMillis)))
    }

  private def rowIdIn(sql: Sql, roomId: RoomId, messageId: MessageId): Option[Long] =
    sql.query(SelectRowId, statement => bindMessage(statement, messageId, roomId), readRowId)

  private def movedForward(sql: Sql, marker: Marker): Boolean =
    sql.update(UpsertForward, statement => bindMarker(statement, marker)) == 1

  private def readRowId(rows: ResultSet): Option[Long] =
    if rows.next() then Some(rows.getLong(1)) else None

  private val SelectRowId: String =
    "SELECT rowid FROM messages WHERE id = ? AND room_id = ?"

  // The WHERE on the update half is what keeps the marker from moving back.
  private val UpsertForward: String =
    "INSERT INTO room_reads(account_id, room_id, last_read_message_id, last_read_rowid, last_read_at) " +
      "VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, room_id) DO UPDATE SET " +
      "last_read_message_id = excluded.last_read_message_id, last_read_rowid = excluded.last_read_rowid, " +
      "last_read_at = excluded.last_read_at WHERE excluded.last_read_rowid > room_reads.last_read_rowid"

  private def bindMessage(statement: PreparedStatement, messageId: MessageId, roomId: RoomId): Unit =
    statement.setString(1, messageId.text)
    statement.setString(2, roomId.text)

  private def bindMarker(statement: PreparedStatement, marker: Marker): Unit =
    statement.setString(1, marker.accountId.text)
    statement.setString(2, marker.roomId.text)
    statement.setString(3, marker.messageId.text)
    statement.setLong(4, marker.rowId)
    statement.setLong(5, marker.atMillis)

  private final class Marker(
    val accountId: AccountId,
    val roomId: RoomId,
    val messageId: MessageId,
    val rowId: Long,
    val atMillis: Long,
  )

object ReadMarkers:
  /**
   * Puts a new member's marker on the room's newest message, so joining a room
   * with history does not show all of it as unread. An empty room gets no marker:
   * every message after the join is then unread, as it should be.
   */
  def startAtNewest(sql: Sql, accountId: AccountId, roomId: RoomId, nowMillis: Long): Unit =
    sql.update(InsertAtNewest, statement => bindStart(statement, accountId, roomId, nowMillis))
    ()

  private val InsertAtNewest: String =
    "INSERT OR IGNORE INTO room_reads(account_id, room_id, last_read_message_id, last_read_rowid, last_read_at) " +
      "SELECT ?1, ?2, id, rowid, ?3 FROM messages WHERE room_id = ?2 ORDER BY rowid DESC LIMIT 1"

  private def bindStart(statement: PreparedStatement, accountId: AccountId, roomId: RoomId, nowMillis: Long): Unit =
    statement.setString(1, accountId.text)
    statement.setString(2, roomId.text)
    statement.setLong(3, nowMillis)
