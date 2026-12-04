package com.worxbend.vesper.message

import java.sql.PreparedStatement
import java.sql.ResultSet
import java.sql.SQLException
import scala.annotation.tailrec
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.Rooms

final class Messages(store: Store, rooms: Rooms, onInserted: Message => Unit):
  // Insert first. The unique constraint is the claim; a prior read misses a concurrent insert.
  def post(draft: TextPost): Either[MessageRefusal, Message] =
    try notifyInserted(insertNew(draft, System.currentTimeMillis()))
    catch
      case failure: SQLException if isClientReplay(failure) => replay(draft)

  private def notifyInserted(stored: Either[MessageRefusal, Message]): Either[MessageRefusal, Message] =
    stored.foreach(onInserted)
    stored

  def appendCallStarted(sql: Sql, line: CallLine, mode: CallMode, createdAt: Long): Message =
    sql.update(InsertCallStarted, statement => bindCall(statement, line, mode, createdAt))
    callMessage(line, mode, MessageKind.CallStarted, createdAt)

  def appendCallEnded(sql: Sql, line: CallLine, mode: CallMode, createdAt: Long): Message =
    sql.update(InsertCallEnded, statement => bindCall(statement, line, mode, createdAt))
    callMessage(line, mode, MessageKind.CallEnded, createdAt)

  def publish(message: Message): Unit =
    onInserted(message)

  def authorOf(sql: Sql, messageId: MessageId): Option[AccountId] =
    sql.query(SelectAuthor, statement => statement.setString(1, messageId.text), readAuthor)

  /**
   * Loads one page of the log for a member and passes it to `decorate` inside the
   * same read transaction, so the page and whatever `decorate` reads about it
   * (attached files, deletion marks) come from one snapshot and one connection.
   */
  def page[A](
    accountId: AccountId,
    roomId: RoomId,
    before: Option[MessageId],
  )(decorate: (Sql, Vector[Message]) => A): Either[MessageRefusal, A] =
    store.read(sql => pageForMember(sql, accountId, roomId, before).map(loaded => decorate(sql, loaded)))

  private val PageLimit: Int = 50
  private val SqliteConstraint: Int = 19
  private val SqliteConstraintUnique: Int = 2067
  private val MessageColumns: String =
    "id, room_id, author_id, body, client_message_id, kind, created_at"
  private val InsertMessage: String =
    "INSERT INTO messages(" + MessageColumns + ") VALUES (?, ?, ?, ?, ?, 'text', ?)"
  private val InsertCallStarted: String =
    "INSERT INTO messages(" + MessageColumns + ") VALUES (?, ?, ?, ?, ?, 'call_started', ?)"
  private val InsertCallEnded: String =
    "INSERT INTO messages(" + MessageColumns + ") VALUES (?, ?, ?, ?, ?, 'call_ended', ?)"
  private val SelectAuthor: String =
    "SELECT author_id FROM messages WHERE id = ?"
  private val SelectByClient: String =
    "SELECT " + MessageColumns + " FROM messages WHERE author_id = ? AND client_message_id = ?"
  private val SelectRowId: String =
    "SELECT rowid FROM messages WHERE id = ? AND room_id = ?"
  private val SelectNewest: String =
    "SELECT " + MessageColumns + " FROM messages WHERE room_id = ? ORDER BY rowid DESC LIMIT " + PageLimit
  private val SelectOlder: String =
    "SELECT " + MessageColumns + " FROM messages " +
      "WHERE room_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT " + PageLimit

  private def insertNew(draft: TextPost, createdAt: Long): Either[MessageRefusal, Message] =
    store.transact { sql =>
      if !rooms.isMember(sql, draft.roomId, draft.authorId) then Left(MessageRefusal.Denied)
      else Right(writeRow(sql, draft, createdAt))
    }

  private def writeRow(sql: Sql, draft: TextPost, createdAt: Long): Message =
    sql.update(InsertMessage, statement => bindInsert(statement, draft, createdAt))
    postedMessage(draft, createdAt)

  private def replay(draft: TextPost): Either[MessageRefusal, Message] =
    store.transact { sql =>
      if !rooms.isMember(sql, draft.roomId, draft.authorId) then Left(MessageRefusal.Denied)
      else sameOrConflict(sql, draft)
    }

  private def sameOrConflict(sql: Sql, draft: TextPost): Either[MessageRefusal, Message] =
    storedForAuthor(sql, draft) match
      case Some(stored) if stored.body == draft.body => Right(stored)
      case Some(_) => Left(MessageRefusal.Conflict(MessageRefusal.ReusedId))
      case None => missingClientRow()

  private def missingClientRow(): Nothing =
    throw IllegalStateException("Client message id vanished after the unique constraint.")

  private def storedForAuthor(sql: Sql, draft: TextPost): Option[Message] =
    sql.query(SelectByClient, statement => bindClient(statement, draft), readOne)

  private def pageForMember(
    sql: Sql,
    accountId: AccountId,
    roomId: RoomId,
    before: Option[MessageId],
  ): Either[MessageRefusal, Vector[Message]] =
    if !rooms.isMember(sql, roomId, accountId) then Left(MessageRefusal.Denied)
    else loadPage(sql, roomId, before)

  private def loadPage(
    sql: Sql,
    roomId: RoomId,
    before: Option[MessageId],
  ): Either[MessageRefusal, Vector[Message]] =
    before match
      case None => Right(newest(sql, roomId))
      case Some(messageId) => olderPage(sql, roomId, messageId)

  private def olderPage(
    sql: Sql,
    roomId: RoomId,
    messageId: MessageId,
  ): Either[MessageRefusal, Vector[Message]] =
    storedRowId(sql, roomId, messageId) match
      case None => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case Some(rowId) => Right(olderThan(sql, roomId, rowId))

  private def newest(sql: Sql, roomId: RoomId): Vector[Message] =
    sql.query(SelectNewest, statement => bindRoom(statement, roomId), readPage)

  private def olderThan(sql: Sql, roomId: RoomId, rowId: Long): Vector[Message] =
    sql.query(SelectOlder, statement => bindOlder(statement, roomId, rowId), readPage)

  private def storedRowId(sql: Sql, roomId: RoomId, messageId: MessageId): Option[Long] =
    sql.query(SelectRowId, statement => bindMessage(statement, messageId, roomId), readRowId)

  private def bindCall(statement: PreparedStatement, line: CallLine, mode: CallMode, createdAt: Long): Unit =
    statement.setString(1, line.messageId.text)
    statement.setString(2, line.roomId.text)
    statement.setString(3, line.authorId.text)
    statement.setString(4, CallMode.text(mode))
    statement.setString(5, line.clientMessageId.text)
    statement.setLong(6, createdAt)

  private def bindInsert(statement: PreparedStatement, draft: TextPost, createdAt: Long): Unit =
    statement.setString(1, draft.messageId.text)
    statement.setString(2, draft.roomId.text)
    statement.setString(3, draft.authorId.text)
    statement.setString(4, draft.body)
    statement.setString(5, draft.clientMessageId.text)
    statement.setLong(6, createdAt)

  private def bindClient(statement: PreparedStatement, draft: TextPost): Unit =
    statement.setString(1, draft.authorId.text)
    statement.setString(2, draft.clientMessageId.text)

  private def bindRoom(statement: PreparedStatement, roomId: RoomId): Unit =
    statement.setString(1, roomId.text)

  private def bindOlder(statement: PreparedStatement, roomId: RoomId, rowId: Long): Unit =
    statement.setString(1, roomId.text)
    statement.setLong(2, rowId)

  private def bindMessage(statement: PreparedStatement, messageId: MessageId, roomId: RoomId): Unit =
    statement.setString(1, messageId.text)
    statement.setString(2, roomId.text)

  private def readOne(rows: ResultSet): Option[Message] =
    if !rows.next() then None else Some(messageFrom(rows))

  private def readAuthor(rows: ResultSet): Option[AccountId] =
    if !rows.next() then None else Some(AccountId(rows.getString(1)))

  private def readRowId(rows: ResultSet): Option[Long] =
    if !rows.next() then None else Some(rows.getLong(1))

  private def readPage(rows: ResultSet): Vector[Message] =
    readReversed(rows, Nil).reverse.toVector

  @tailrec
  private def readReversed(rows: ResultSet, loaded: List[Message]): List[Message] =
    if !rows.next() then loaded
    else readReversed(rows, messageFrom(rows) :: loaded)

  private def messageFrom(rows: ResultSet): Message =
    Message(
      MessageId(rows.getString(1)),
      RoomId(rows.getString(2)),
      AccountId(rows.getString(3)),
      rows.getString(4),
      ClientMessageId(rows.getString(5)),
      MessageKind.parse(rows.getString(6)),
      rows.getLong(7),
    )

  private def callMessage(line: CallLine, mode: CallMode, kind: MessageKind, createdAt: Long): Message =
    Message(
      line.messageId,
      line.roomId,
      line.authorId,
      CallMode.text(mode),
      line.clientMessageId,
      kind,
      createdAt,
    )

  private def postedMessage(draft: TextPost, createdAt: Long): Message =
    Message(
      draft.messageId,
      draft.roomId,
      draft.authorId,
      draft.body,
      draft.clientMessageId,
      MessageKind.Text,
      createdAt,
    )

  private def isClientReplay(failure: SQLException): Boolean =
    isUnique(failure) && sqlMessage(failure).contains("client_message_id")

  private def isUnique(failure: SQLException): Boolean =
    val code = failure.getErrorCode
    code == SqliteConstraint || code == SqliteConstraintUnique

  private def sqlMessage(failure: SQLException): String =
    Option(failure.getMessage).getOrElse("")
