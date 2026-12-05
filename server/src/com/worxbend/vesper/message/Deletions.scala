package com.worxbend.vesper.message

import java.sql.PreparedStatement
import java.sql.ResultSet
import java.sql.SQLException
import scala.annotation.tailrec
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.file.FileId
import com.worxbend.vesper.file.Files
import com.worxbend.vesper.room.RoomFacts
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.Rooms

/** Message deletion and deletion requests. `onErased` hears of every deleted message after its commit. */
final class Deletions(store: Store, rooms: Rooms, files: Files, onErased: (RoomId, MessageId) => Unit):
  def remove(accountId: AccountId, messageId: MessageId): Either[MessageRefusal, Unit] =
    store.transact(sql => removeIn(sql, accountId, messageId)) match
      case Left(refusal) => Left(refusal)
      case Right(erased) =>
        afterErase(erased)
        Right(())

  // Insert first. The unique index is the claim; a prior read misses a concurrent insert.
  def request(
    accountId: AccountId,
    messageId: MessageId,
    requestId: String,
  ): Either[MessageRefusal, DeletionRequest] =
    try insertPending(accountId, messageId, requestId)
    catch case failure: SQLException if isPendingClash(failure) => sameOpen(accountId, messageId)

  def accept(accountId: AccountId, requestId: String): Either[MessageRefusal, DeletionRequest] =
    accepted(store.transact(sql => acceptIn(sql, accountId, requestId)))

  def decline(accountId: AccountId, requestId: String): Either[MessageRefusal, DeletionRequest] =
    store.transact(sql => declineIn(sql, accountId, requestId))

  def cancel(accountId: AccountId, requestId: String): Either[MessageRefusal, Unit] =
    store.transact(sql => cancelIn(sql, accountId, requestId))

  def visible(sql: Sql, accountId: AccountId, roomId: RoomId, messageIds: Vector[MessageId]): Vector[DeletionRequest] =
    if messageIds.isEmpty then Vector.empty
    else visibleIn(sql, accountId, roomId, messageIds)

  private val SqliteConstraint: Int = 19
  private val SqliteConstraintUnique: Int = 2067
  private val SelectPlace: String = "SELECT id, room_id FROM messages WHERE id = ?"
  private val SelectById: String =
    "SELECT id, message_id, requester_id, status FROM deletion_requests WHERE id = ?"
  private val SelectPending: String =
    "SELECT id, message_id, requester_id, status FROM deletion_requests " +
      "WHERE message_id = ? AND status = 'pending'"
  private val InsertRequest: String =
    "INSERT INTO deletion_requests(id, message_id, requester_id, status) VALUES (?, ?, ?, 'pending')"
  private val SetStatus: String =
    "UPDATE deletion_requests SET status = ? WHERE id = ? AND status = 'pending'"
  private val DeleteRequests: String = "DELETE FROM deletion_requests WHERE message_id = ?"
  private val DeleteMessage: String = "DELETE FROM messages WHERE id = ?"
  private val InsertTombstone: String =
    "INSERT OR REPLACE INTO message_deletions(message_id, room_id, message_rowid, created_at, deleted_at) " +
      "SELECT id, room_id, rowid, created_at, ? FROM messages WHERE id = ?"

  // Rows are committed. Unlink only after that, so a rollback keeps the bytes.
  private def afterErase(erased: Erased): Unit =
    files.discard(erased.fileIds)
    onErased(erased.place.roomId, erased.place.messageId)

  private def accepted(removed: Either[MessageRefusal, Removed]): Either[MessageRefusal, DeletionRequest] =
    removed match
      case Left(refusal) => Left(refusal)
      case Right(done) =>
        afterErase(done.erased)
        Right(done.request.copy(status = DeletionStatus.Accepted))

  private def removeIn(
    sql: Sql,
    accountId: AccountId,
    messageId: MessageId,
  ): Either[MessageRefusal, Erased] =
    place(sql, messageId) match
      case None => Left(MessageRefusal.Denied)
      case Some(found) => removeFound(sql, accountId, found)

  private def removeFound(
    sql: Sql,
    accountId: AccountId,
    found: MessagePlace,
  ): Either[MessageRefusal, Erased] =
    if !rooms.isMember(sql, found.roomId, accountId) then Left(MessageRefusal.Denied)
    else removeAllowed(sql, accountId, found)

  private def removeAllowed(
    sql: Sql,
    accountId: AccountId,
    found: MessagePlace,
  ): Either[MessageRefusal, Erased] =
    rooms.facts(sql, found.roomId) match
      case Some(facts) if canDelete(facts, accountId) => Right(erase(sql, found))
      case _ => Left(MessageRefusal.Denied)

  private def canDelete(facts: RoomFacts, accountId: AccountId): Boolean =
    facts.direct || facts.creatorId == accountId

  private def insertPending(
    accountId: AccountId,
    messageId: MessageId,
    requestId: String,
  ): Either[MessageRefusal, DeletionRequest] =
    store.transact(sql => insertIn(sql, accountId, messageId, requestId))

  private def insertIn(
    sql: Sql,
    accountId: AccountId,
    messageId: MessageId,
    requestId: String,
  ): Either[MessageRefusal, DeletionRequest] =
    place(sql, messageId) match
      case None => Left(MessageRefusal.Denied)
      case Some(found) => insertFor(sql, accountId, found, requestId)

  private def insertFor(
    sql: Sql,
    accountId: AccountId,
    found: MessagePlace,
    requestId: String,
  ): Either[MessageRefusal, DeletionRequest] =
    if !rooms.isMember(sql, found.roomId, accountId) then Left(MessageRefusal.Denied)
    else requestAllowed(sql, accountId, found, requestId)

  private def requestAllowed(
    sql: Sql,
    accountId: AccountId,
    found: MessagePlace,
    requestId: String,
  ): Either[MessageRefusal, DeletionRequest] =
    rooms.facts(sql, found.roomId) match
      case Some(facts) if canRequest(facts, accountId) => Right(writePending(sql, found, accountId, requestId))
      case Some(_) => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case None => Left(MessageRefusal.Denied)

  private def canRequest(facts: RoomFacts, accountId: AccountId): Boolean =
    !facts.direct && facts.creatorId != accountId

  private def writePending(
    sql: Sql,
    found: MessagePlace,
    accountId: AccountId,
    requestId: String,
  ): DeletionRequest =
    sql.update(InsertRequest, statement => bindInsert(statement, requestId, found.messageId, accountId))
    DeletionRequest(requestId, found.messageId, accountId, DeletionStatus.Pending)

  private def sameOpen(accountId: AccountId, messageId: MessageId): Either[MessageRefusal, DeletionRequest] =
    store.transact(sql => openForRequester(sql, accountId, messageId))

  private def openForRequester(
    sql: Sql,
    accountId: AccountId,
    messageId: MessageId,
  ): Either[MessageRefusal, DeletionRequest] =
    pendingOn(sql, messageId) match
      case Some(existing) if existing.requesterId == accountId => reopen(sql, accountId, messageId, existing)
      case Some(_) => Left(MessageRefusal.Conflict(MessageRefusal.OpenDeletion))
      case None => Left(MessageRefusal.Denied)

  private def reopen(
    sql: Sql,
    accountId: AccountId,
    messageId: MessageId,
    existing: DeletionRequest,
  ): Either[MessageRefusal, DeletionRequest] =
    if memberOfMessage(sql, accountId, messageId) then Right(existing) else Left(MessageRefusal.Denied)

  private def acceptIn(sql: Sql, accountId: AccountId, requestId: String): Either[MessageRefusal, Removed] =
    load(sql, requestId) match
      case None => Left(MessageRefusal.Denied)
      case Some(request) => acceptLoaded(sql, accountId, request)

  private def acceptLoaded(
    sql: Sql,
    accountId: AccountId,
    request: DeletionRequest,
  ): Either[MessageRefusal, Removed] =
    request.status match
      case DeletionStatus.Pending => acceptPending(sql, accountId, request)
      case DeletionStatus.Accepted => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case DeletionStatus.Declined => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case DeletionStatus.Cancelled => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))

  private def acceptPending(
    sql: Sql,
    accountId: AccountId,
    request: DeletionRequest,
  ): Either[MessageRefusal, Removed] =
    place(sql, request.messageId) match
      case Some(found) if groupCreator(sql, accountId, found.roomId) => Right(new Removed(request, erase(sql, found)))
      case _ => Left(MessageRefusal.Denied)

  private def declineIn(
    sql: Sql,
    accountId: AccountId,
    requestId: String,
  ): Either[MessageRefusal, DeletionRequest] =
    load(sql, requestId) match
      case None => Left(MessageRefusal.Denied)
      case Some(request) => declineLoaded(sql, accountId, request)

  private def declineLoaded(
    sql: Sql,
    accountId: AccountId,
    request: DeletionRequest,
  ): Either[MessageRefusal, DeletionRequest] =
    if !creatorOf(sql, accountId, request.messageId) then Left(MessageRefusal.Denied)
    else closeDeclined(sql, request)

  private def closeDeclined(sql: Sql, request: DeletionRequest): Either[MessageRefusal, DeletionRequest] =
    request.status match
      case DeletionStatus.Pending => Right(markDeclined(sql, request))
      case DeletionStatus.Declined => Right(request)
      case DeletionStatus.Cancelled => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case DeletionStatus.Accepted => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))

  private def markDeclined(sql: Sql, request: DeletionRequest): DeletionRequest =
    storeStatus(sql, request, DeletionStatus.Declined)
    request.copy(status = DeletionStatus.Declined)

  private def cancelIn(sql: Sql, accountId: AccountId, requestId: String): Either[MessageRefusal, Unit] =
    load(sql, requestId) match
      case None => Left(MessageRefusal.Denied)
      case Some(request) if request.requesterId != accountId => Left(MessageRefusal.Denied)
      case Some(request) => cancelOwned(sql, request)

  private def cancelOwned(sql: Sql, request: DeletionRequest): Either[MessageRefusal, Unit] =
    request.status match
      case DeletionStatus.Pending =>
        storeStatus(sql, request, DeletionStatus.Cancelled)
        Right(())
      case DeletionStatus.Cancelled => Right(())
      case DeletionStatus.Declined => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
      case DeletionStatus.Accepted => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))

  private def storeStatus(sql: Sql, request: DeletionRequest, status: DeletionStatus): Unit =
    sql.update(SetStatus, statement => bindStatus(statement, request.id, status))
    ()

  private def creatorOf(sql: Sql, accountId: AccountId, messageId: MessageId): Boolean =
    place(sql, messageId) match
      case Some(found) => groupCreator(sql, accountId, found.roomId)
      case None => false

  private def groupCreator(sql: Sql, accountId: AccountId, roomId: RoomId): Boolean =
    rooms.facts(sql, roomId) match
      case Some(facts) => isGroupCreator(facts, accountId) && rooms.isMember(sql, roomId, accountId)
      case None => false

  private def isGroupCreator(facts: RoomFacts, accountId: AccountId): Boolean =
    !facts.direct && facts.creatorId == accountId

  private def memberOfMessage(sql: Sql, accountId: AccountId, messageId: MessageId): Boolean =
    place(sql, messageId) match
      case Some(found) => rooms.isMember(sql, found.roomId, accountId)
      case None => false

  private def erase(sql: Sql, found: MessagePlace): Erased =
    val storedIds = files.detach(sql, found.messageId)
    deleteRequests(sql, found.messageId)
    sql.update(InsertTombstone, statement => bindTombstone(statement, found.messageId))
    deleteMessage(sql, found.messageId)
    new Erased(found, storedIds)

  private def bindTombstone(statement: PreparedStatement, messageId: MessageId): Unit =
    statement.setLong(1, System.currentTimeMillis())
    statement.setString(2, messageId.text)

  private def deleteRequests(sql: Sql, messageId: MessageId): Unit =
    sql.update(DeleteRequests, statement => statement.setString(1, messageId.text))
    ()

  private def deleteMessage(sql: Sql, messageId: MessageId): Unit =
    val deleted = sql.update(DeleteMessage, statement => statement.setString(1, messageId.text))
    if deleted != 1 then missingMessage()

  private def missingMessage(): Nothing =
    throw IllegalStateException("Message disappeared during delete.")

  private def visibleIn(
    sql: Sql,
    accountId: AccountId,
    roomId: RoomId,
    messageIds: Vector[MessageId],
  ): Vector[DeletionRequest] =
    if !rooms.isMember(sql, roomId, accountId) then Vector.empty
    else visibleMember(sql, new VisiblePage(accountId, roomId, messageIds))

  private def visibleMember(sql: Sql, page: VisiblePage): Vector[DeletionRequest] =
    rooms.facts(sql, page.roomId) match
      case None => Vector.empty
      case Some(facts) => pendingVisible(sql, page, facts)

  private def pendingVisible(sql: Sql, page: VisiblePage, facts: RoomFacts): Vector[DeletionRequest] =
    if isGroupCreator(facts, page.accountId) then pendingForCreator(sql, page)
    else pendingForRequester(sql, page)

  private def pendingForCreator(sql: Sql, page: VisiblePage): Vector[DeletionRequest] =
    val sqlText = Deletions.SelectByCreatorPrefix + marks(page.messageIds) + Deletions.IdListSuffix
    sql.query(sqlText, statement => bindCreator(statement, page), readAll)

  private def pendingForRequester(sql: Sql, page: VisiblePage): Vector[DeletionRequest] =
    val sqlText = Deletions.SelectByRequesterPrefix + marks(page.messageIds) + Deletions.IdListSuffix
    sql.query(sqlText, statement => bindRequester(statement, page), readAll)

  private def marks(messageIds: Vector[MessageId]): String =
    List.fill(messageIds.length)("?").mkString(",")

  private def bindCreator(statement: PreparedStatement, page: VisiblePage): Unit =
    statement.setString(1, page.roomId.text)
    bindIds(statement, page.messageIds, 0, CreatorIdOffset)

  private def bindRequester(statement: PreparedStatement, page: VisiblePage): Unit =
    statement.setString(1, page.roomId.text)
    statement.setString(2, page.accountId.text)
    bindIds(statement, page.messageIds, 0, RequesterIdOffset)

  @tailrec
  private def bindIds(
    statement: PreparedStatement,
    messageIds: Vector[MessageId],
    index: Int,
    first: Int,
  ): Unit =
    if index == messageIds.length then ()
    else
      statement.setString(first + index, messageIds(index).text)
      bindIds(statement, messageIds, index + 1, first)

  private def place(sql: Sql, messageId: MessageId): Option[MessagePlace] =
    sql.query(SelectPlace, statement => statement.setString(1, messageId.text), readPlace)

  private def readPlace(rows: ResultSet): Option[MessagePlace] =
    if !rows.next() then None else Some(placeFrom(rows))

  private def placeFrom(rows: ResultSet): MessagePlace =
    new MessagePlace(MessageId(rows.getString(1)), RoomId(rows.getString(2)))

  private def load(sql: Sql, requestId: String): Option[DeletionRequest] =
    sql.query(SelectById, statement => statement.setString(1, requestId), readOne)

  private def pendingOn(sql: Sql, messageId: MessageId): Option[DeletionRequest] =
    sql.query(SelectPending, statement => statement.setString(1, messageId.text), readOne)

  private def readOne(rows: ResultSet): Option[DeletionRequest] =
    if !rows.next() then None else Some(requestFrom(rows))

  private def readAll(rows: ResultSet): Vector[DeletionRequest] =
    readReversed(rows, Nil).reverse.toVector

  @tailrec
  private def readReversed(rows: ResultSet, loaded: List[DeletionRequest]): List[DeletionRequest] =
    if !rows.next() then loaded
    else readReversed(rows, requestFrom(rows) :: loaded)

  private def requestFrom(rows: ResultSet): DeletionRequest =
    DeletionRequest(
      rows.getString(1),
      MessageId(rows.getString(2)),
      AccountId(rows.getString(3)),
      DeletionStatus.parse(rows.getString(4)),
    )

  private def bindInsert(
    statement: PreparedStatement,
    requestId: String,
    messageId: MessageId,
    accountId: AccountId,
  ): Unit =
    statement.setString(1, requestId)
    statement.setString(2, messageId.text)
    statement.setString(3, accountId.text)

  private def bindStatus(statement: PreparedStatement, requestId: String, status: DeletionStatus): Unit =
    statement.setString(1, DeletionStatus.text(status))
    statement.setString(2, requestId)

  private def isPendingClash(failure: SQLException): Boolean =
    isUnique(failure) && mentionsPending(sqlMessage(failure))

  private def isUnique(failure: SQLException): Boolean =
    val code = failure.getErrorCode
    code == SqliteConstraint || code == SqliteConstraintUnique

  private def mentionsPending(detail: String): Boolean =
    detail.contains("message_id") || detail.contains("deletion_requests_one_pending")

  private def sqlMessage(failure: SQLException): String =
    Option(failure.getMessage).getOrElse("")

  private val CreatorIdOffset: Int = 2
  private val RequesterIdOffset: Int = 3

  private final class MessagePlace(val messageId: MessageId, val roomId: RoomId)
  private final class Erased(val place: MessagePlace, val fileIds: Vector[FileId])
  private final class Removed(val request: DeletionRequest, val erased: Erased)
  private final class VisiblePage(val accountId: AccountId, val roomId: RoomId, val messageIds: Vector[MessageId])

object Deletions:
  // CROSS JOIN fixes deletion_requests as the outer loop. Pending requests are few
  // and found through deletion_requests_one_pending by message id; each match then
  // costs one primary-key lookup in messages. With a plain JOIN and no table
  // statistics SQLite started from messages_by_room and walked every message in
  // the room on each page request (25 ms at 114k messages).
  private[message] val SelectByCreatorPrefix: String =
    "SELECT d.id, d.message_id, d.requester_id, d.status FROM deletion_requests d " +
      "CROSS JOIN messages m ON m.id = d.message_id " +
      "WHERE d.status = 'pending' AND m.room_id = ? AND d.message_id IN ("
  private[message] val SelectByRequesterPrefix: String =
    "SELECT d.id, d.message_id, d.requester_id, d.status FROM deletion_requests d " +
      "CROSS JOIN messages m ON m.id = d.message_id " +
      "WHERE d.status = 'pending' AND m.room_id = ? AND d.requester_id = ? AND d.message_id IN ("
  private[message] val IdListSuffix: String = ")"
