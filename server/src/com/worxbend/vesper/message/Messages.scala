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
    advanceSequence(sql)
    sql.update(InsertCallStarted, statement => bindCall(statement, line, mode, createdAt))
    callMessage(line, mode, MessageKind.CallStarted, createdAt)

  def appendCallEnded(sql: Sql, line: CallLine, mode: CallMode, createdAt: Long): Message =
    advanceSequence(sql)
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

  /**
   * Loads up to `Messages.DeltaLimit` messages strictly newer than `after`, oldest
   * first, with the ids of messages deleted since `after` was written. `after` may
   * itself be deleted: its tombstone still marks the place, until tombstones expire.
   */
  def since[A](
    accountId: AccountId,
    roomId: RoomId,
    after: MessageId,
  )(decorate: (Sql, Vector[Message]) => A): Either[MessageRefusal, Delta[A]] =
    store.read { sql =>
      if !rooms.isMember(sql, roomId, accountId) then Left(MessageRefusal.Denied)
      else
        cursorOf(sql, roomId, after) match
          case None => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
          case Some(cursor) => Right(deltaFrom(sql, roomId, cursor, decorate))
    }

  /**
   * The message, up to `Messages.AroundRadius` older and the same number newer,
   * newest first. A missing id or a different room is the same invalid cursor
   * as `before`. Membership is checked first, matching `page`.
   */
  def around[A](
    accountId: AccountId,
    roomId: RoomId,
    messageId: MessageId,
  )(decorate: (Sql, Vector[Message]) => A): Either[MessageRefusal, Around[A]] =
    store.read { sql =>
      if !rooms.isMember(sql, roomId, accountId) then Left(MessageRefusal.Denied)
      else loadAround(sql, roomId, messageId).map(window => decorateAround(sql, window, decorate))
    }

  private val PageLimit: Int = 50
  private val SqliteConstraint: Int = 19
  private val SqliteConstraintUnique: Int = 2067
  private val MessageColumns: String =
    "id, room_id, author_id, body, client_message_id, kind, created_at"
  private val InsertColumns: String = MessageColumns + ", search_text"
  // Every insert takes its rowid from message_sequence, moved forward just before by
  // AdvanceSequence in the same transaction, so a rowid is never handed out twice.
  // MAX with the table's own highest rowid keeps rows inserted by hand from colliding.
  private val AdvanceSequence: String =
    "UPDATE message_sequence SET last = MAX(last, COALESCE((SELECT MAX(rowid) FROM messages), 0)) + 1"
  private val InsertPrefix: String =
    "INSERT INTO messages(rowid, " + InsertColumns + ") VALUES ((SELECT last FROM message_sequence), "
  private val InsertMessage: String =
    InsertPrefix + "?, ?, ?, ?, ?, 'text', ?, ?)"
  private val InsertCallStarted: String =
    InsertPrefix + "?, ?, ?, ?, ?, 'call_started', ?, ?)"
  private val InsertCallEnded: String =
    InsertPrefix + "?, ?, ?, ?, ?, 'call_ended', ?, ?)"
  private val SelectAuthor: String =
    "SELECT author_id FROM messages WHERE id = ?"
  private val SelectByClient: String =
    "SELECT " + MessageColumns + " FROM messages WHERE author_id = ? AND client_message_id = ?"
  private val SelectRowId: String =
    "SELECT rowid FROM messages WHERE id = ? AND room_id = ?"
  private val SelectNewest: String =
    "SELECT " + MessageColumns + " FROM messages WHERE room_id = ? ORDER BY rowid DESC LIMIT " + PageLimit
  private val SelectCursor: String =
    "SELECT rowid, created_at FROM messages WHERE id = ?1 AND room_id = ?2 " +
      "UNION ALL SELECT message_rowid, created_at FROM message_deletions WHERE message_id = ?1 AND room_id = ?2 " +
      "LIMIT 1"
  // One row past the limit tells whether more messages wait after this delta.
  private val SelectNewer: String =
    "SELECT " + MessageColumns + " FROM messages " +
      "WHERE room_id = ? AND rowid > ? ORDER BY rowid ASC LIMIT " + (Messages.DeltaLimit + 1)
  private val SelectDeletedSince: String =
    "SELECT message_id FROM message_deletions WHERE room_id = ? AND deleted_at >= ? ORDER BY deleted_at, message_id"
  private val SelectOlder: String =
    "SELECT " + MessageColumns + " FROM messages " +
      "WHERE room_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT " + PageLimit
  private val SelectBeforeAnchor: String =
    "SELECT " + MessageColumns + " FROM messages " +
      "WHERE room_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT " + (Messages.AroundRadius + 1)
  private val SelectAfterAnchor: String =
    "SELECT " + MessageColumns + " FROM messages " +
      "WHERE room_id = ? AND rowid > ? ORDER BY rowid ASC LIMIT " + (Messages.AroundRadius + 1)
  private val SelectInRoom: String =
    "SELECT " + MessageColumns + " FROM messages WHERE id = ? AND room_id = ?"

  private def insertNew(draft: TextPost, createdAt: Long): Either[MessageRefusal, Message] =
    store.transact { sql =>
      if !rooms.isMember(sql, draft.roomId, draft.authorId) then Left(MessageRefusal.Denied)
      else Right(writeRow(sql, draft, createdAt))
    }

  private def advanceSequence(sql: Sql): Unit =
    if sql.update(AdvanceSequence, _ => ()) != 1 then
      throw IllegalStateException("The message_sequence row is missing.")

  private def writeRow(sql: Sql, draft: TextPost, createdAt: Long): Message =
    advanceSequence(sql)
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

  private def loadAround(
    sql: Sql,
    roomId: RoomId,
    messageId: MessageId,
  ): Either[MessageRefusal, AroundRows] =
    storedRowId(sql, roomId, messageId) match
      case None => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case Some(rowId) => Right(messagesAround(sql, roomId, messageId, rowId))

  private def messagesAround(sql: Sql, roomId: RoomId, messageId: MessageId, rowId: Long): AroundRows =
    val older = withinRadius(rowsBefore(sql, roomId, rowId))
    val newer = withinRadius(rowsAfter(sql, roomId, rowId))
    val anchor = requireMessage(sql, roomId, messageId)
    val messages = newer.kept.reverse ++ Vector(anchor) ++ older.kept
    new AroundRows(messages, older.hasMore, newer.hasMore)

  private def decorateAround[A](sql: Sql, window: AroundRows, decorate: (Sql, Vector[Message]) => A): Around[A] =
    Around(decorate(sql, window.messages), window.hasOlder, window.hasNewer)

  private def withinRadius(rows: Vector[Message]): RadiusSlice =
    new RadiusSlice(rows.take(Messages.AroundRadius), rows.length > Messages.AroundRadius)

  private def rowsBefore(sql: Sql, roomId: RoomId, rowId: Long): Vector[Message] =
    sql.query(SelectBeforeAnchor, statement => bindOlder(statement, roomId, rowId), readPage)

  private def rowsAfter(sql: Sql, roomId: RoomId, rowId: Long): Vector[Message] =
    sql.query(SelectAfterAnchor, statement => bindOlder(statement, roomId, rowId), readPage)

  private def requireMessage(sql: Sql, roomId: RoomId, messageId: MessageId): Message =
    sql.query(SelectInRoom, statement => bindMessage(statement, messageId, roomId), readOne) match
      case Some(message) => message
      case None => throw IllegalStateException("Message row vanished after its rowid was read.")

  private def cursorOf(sql: Sql, roomId: RoomId, messageId: MessageId): Option[Cursor] =
    sql.query(SelectCursor, statement => bindMessage(statement, messageId, roomId), readCursor)

  private def deltaFrom[A](
    sql: Sql,
    roomId: RoomId,
    cursor: Cursor,
    decorate: (Sql, Vector[Message]) => A,
  ): Delta[A] =
    val newer = sql.query(SelectNewer, statement => bindOlder(statement, roomId, cursor.rowId), readPage)
    val deletedIds = sql.query(SelectDeletedSince, statement => bindDeletedSince(statement, roomId, cursor), readIds)
    val page = newer.take(Messages.DeltaLimit)
    Delta(decorate(sql, page), newer.length > Messages.DeltaLimit, deletedIds)

  private def readCursor(rows: ResultSet): Option[Cursor] =
    if !rows.next() then None else Some(new Cursor(rows.getLong(1), rows.getLong(2)))

  private def readIds(rows: ResultSet): Vector[MessageId] =
    val found = Vector.newBuilder[MessageId]
    while rows.next() do found += MessageId(rows.getString(1))
    found.result()

  private def bindDeletedSince(statement: PreparedStatement, roomId: RoomId, cursor: Cursor): Unit =
    statement.setString(1, roomId.text)
    statement.setLong(2, cursor.createdAt)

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
    statement.setString(7, SearchText.from(CallMode.text(mode)))

  private def bindInsert(statement: PreparedStatement, draft: TextPost, createdAt: Long): Unit =
    statement.setString(1, draft.messageId.text)
    statement.setString(2, draft.roomId.text)
    statement.setString(3, draft.authorId.text)
    statement.setString(4, draft.body)
    statement.setString(5, draft.clientMessageId.text)
    statement.setLong(6, createdAt)
    statement.setString(7, SearchText.from(draft.body))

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

  private final class Cursor(val rowId: Long, val createdAt: Long)
  private final class AroundRows(val messages: Vector[Message], val hasOlder: Boolean, val hasNewer: Boolean)
  private final class RadiusSlice(val kept: Vector[Message], val hasMore: Boolean)

object Messages:
  /** Most messages one `after` delta returns. */
  val DeltaLimit: Int = 200
  /** Messages on each side of an `around` window, not counting the anchor. */
  val AroundRadius: Int = 25

/** One `after` delta: the decorated page, whether more newer messages wait, and ids deleted since the cursor. */
final case class Delta[A](page: A, hasMore: Boolean, deletedIds: Vector[MessageId])
