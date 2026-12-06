package com.worxbend.vesper.file

import java.io.IOException
import java.sql.PreparedStatement
import java.sql.ResultSet
import java.sql.SQLException

import scala.annotation.tailrec

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId

/** Multipart upload sessions. Storage calls stay outside SQLite transactions. */
final class Uploads(store: Store, files: Files, blobs: BlobStore, policy: UploadPolicy):
  def open(
    accountId: AccountId,
    request: UploadRequest.Create,
    fileId: FileId,
    nowMillis: Long,
  ): Either[UploadRefusal, OpenedUpload] =
    abortIdle(nowMillis)
    checked(accountId, request, fileId) match
      case Left(refusal) => Left(refusal)
      case Right(planned) => persist(accountId, request, planned, nowMillis)

  def list(accountId: AccountId, uploadId: FileId, nowMillis: Long): Either[UploadRefusal, ListedUpload] =
    active(accountId, uploadId, nowMillis).map(listed)

  def grant(
    accountId: AccountId,
    uploadId: FileId,
    numbers: Vector[Int],
    nowMillis: Long,
  ): Either[UploadRefusal, SignGrant] =
    active(accountId, uploadId, nowMillis).flatMap(row => signable(row, numbers))

  def slot(accountId: AccountId, uploadId: FileId, number: Int, nowMillis: Long): Either[UploadRefusal, PartSlot] =
    active(accountId, uploadId, nowMillis).flatMap(row => oneSlot(row, number))

  def touch(accountId: AccountId, uploadId: FileId, nowMillis: Long): Either[UploadRefusal, Unit] =
    active(accountId, uploadId, nowMillis).map(_ => ())

  def finish(
    accountId: AccountId,
    uploadId: FileId,
    messageId: MessageId,
    nowMillis: Long,
  ): Either[UploadRefusal, AttachedUpload] =
    active(accountId, uploadId, nowMillis).flatMap(row => assemble(row, messageId, nowMillis))

  def cancel(accountId: AccountId, uploadId: FileId, nowMillis: Long): Either[UploadRefusal, Unit] =
    active(accountId, uploadId, nowMillis).map { row =>
      abortStored(row)
      ()
    }

  def abortIdle(nowMillis: Long): Unit =
    rethrow(store.read(sql => staleRows(sql, cutoff(nowMillis))).flatMap(tryAbort))

  private def checked(
    accountId: AccountId,
    request: UploadRequest.Create,
    fileId: FileId,
  ): Either[UploadRefusal, Planned] =
    if !files.isMember(accountId, request.roomId) then Left(UploadRefusal.Denied)
    else if blocked(request.name) then Left(UploadRefusal.Unsupported)
    else if policy.overFile(request.byteSize) then Left(UploadRefusal.TooLarge)
    else if policy.overPart(request.byteSize) then Left(UploadRefusal.PartLimit)
    else Right(Planned(fileId, PartPlan.partSizeBytes(request.byteSize)))

  private def blocked(name: String): Boolean =
    FileName.isBlocked(name) || FileName.isBlocked(FileName.downloadName(name))

  private def persist(
    accountId: AccountId,
    request: UploadRequest.Create,
    planned: Planned,
    nowMillis: Long,
  ): Either[UploadRefusal, OpenedUpload] =
    val draft = SessionDraft(accountId, request, start(planned), planned.partSize, nowMillis)
    insertOrAbort(draft).flatMap(opened => charge(draft, opened))

  private def start(planned: Planned): BlobUpload =
    BlobUpload(planned.fileId.text, blobs.beginUpload(planned.fileId.text))

  private def insertOrAbort(draft: SessionDraft): Either[UploadRefusal, OpenedUpload] =
    val saved =
      try store.transact(sql => insertSession(sql, draft))
      catch
        case failure: SQLException =>
          blobs.abortUpload(draft.located)
          throw failure
    saved.left.foreach(_ => blobs.abortUpload(draft.located))
    saved

  private def charge(draft: SessionDraft, opened: OpenedUpload): Either[UploadRefusal, OpenedUpload] =
    if policy.take(draft.accountId.text, draft.request.byteSize, draft.nowMillis) then Right(opened)
    else
      drop(draft)
      Left(UploadRefusal.Limited)

  private def insertSession(sql: Sql, draft: SessionDraft): Either[UploadRefusal, OpenedUpload] =
    if policy.overQuota(usedBytes(sql, draft.accountId), draft.request.byteSize) then Left(UploadRefusal.Quota)
    else if sql.update(InsertSql, statement => bindInsert(statement, draft)) == 1 then Right(openedOf(draft))
    else Left(UploadRefusal.Denied)

  private def active(accountId: AccountId, uploadId: FileId, nowMillis: Long): Either[UploadRefusal, SessionRow] =
    store.transact(sql => access(sql, accountId, uploadId, nowMillis)) match
      case Access.Open(row) => Right(row)
      case Access.Stale(row) =>
        abortStored(row)
        Left(UploadRefusal.Denied)
      case Access.Absent => Left(UploadRefusal.Denied)

  private def access(sql: Sql, accountId: AccountId, uploadId: FileId, nowMillis: Long): Access =
    load(sql, accountId, uploadId) match
      case None => Access.Absent
      case Some(row) if row.touchedAt < cutoff(nowMillis) => Access.Stale(row)
      case Some(row) =>
        touchRow(sql, row, nowMillis)
        Access.Open(row)

  private def signable(row: SessionRow, numbers: Vector[Int]): Either[UploadRefusal, SignGrant] =
    if numbers.isEmpty || numbers.length > PartPlan.MaxSignedParts then Left(UploadRefusal.Invalid)
    else if numbers.distinct.length != numbers.length then Left(UploadRefusal.Invalid)
    else if numbers.exists(number => !PartPlan.inRange(row.byteSize, number)) then Left(UploadRefusal.Invalid)
    else Right(SignGrant(uploadOf(row), numbers))

  private def oneSlot(row: SessionRow, number: Int): Either[UploadRefusal, PartSlot] =
    if !PartPlan.inRange(row.byteSize, number) then Left(UploadRefusal.Invalid)
    else Right(PartSlot(uploadOf(row), number, PartPlan.partBytes(row.byteSize, number)))

  private def listed(row: SessionRow): ListedUpload =
    ListedUpload(row.id, row.byteSize, row.partSize, blobs.listParts(uploadOf(row)))

  private def assemble(
    row: SessionRow,
    messageId: MessageId,
    nowMillis: Long,
  ): Either[UploadRefusal, AttachedUpload] =
    if row.assembled then attachKnown(row, messageId) else commit(row, messageId, nowMillis)

  private def commit(
    row: SessionRow,
    messageId: MessageId,
    nowMillis: Long,
  ): Either[UploadRefusal, AttachedUpload] =
    val parts = blobs.listParts(uploadOf(row))
    if PartPlan.matches(row.byteSize, parts) then assembled(row, parts, messageId, nowMillis)
    else resumed(row, messageId, nowMillis)

  private def assembled(
    row: SessionRow,
    parts: Vector[StoredPart],
    messageId: MessageId,
    nowMillis: Long,
  ): Either[UploadRefusal, AttachedUpload] =
    blobs.completeUpload(uploadOf(row), parts.sortBy(_.number))
    confirmSize(row, messageId, nowMillis)

  /** A crash after storage assembled the object leaves no part list. The object is the upload. */
  private def resumed(
    row: SessionRow,
    messageId: MessageId,
    nowMillis: Long,
  ): Either[UploadRefusal, AttachedUpload] =
    blobs.objectBytes(row.id) match
      case Some(size) if size == row.byteSize =>
        markAssembled(row, nowMillis)
        attachKnown(row.copy(assembled = true), messageId)
      case _ => Left(UploadRefusal.Incomplete)

  private def confirmSize(
    row: SessionRow,
    messageId: MessageId,
    nowMillis: Long,
  ): Either[UploadRefusal, AttachedUpload] =
    if blobs.objectSize(row.id) != row.byteSize then discard(row, UploadRefusal.Incomplete)
    else
      markAssembled(row, nowMillis)
      attachKnown(row.copy(assembled = true), messageId)

  private def attachKnown(row: SessionRow, messageId: MessageId): Either[UploadRefusal, AttachedUpload] =
    sniffed(row) match
      case Left(refusal) => Left(refusal)
      case Right(media) => place(row, messageId, media)

  private def sniffed(row: SessionRow): Either[UploadRefusal, String] =
    if row.mediaType.nonEmpty then Right(row.mediaType)
    else readType(row)

  private def readType(row: SessionRow): Either[UploadRefusal, String] =
    FileSniff.mediaType(blobs.objectLeading(row.id, PartPlan.SniffBytes)) match
      case Left(_) => discard(row, UploadRefusal.Unsupported)
      case Right(media) =>
        saveMedia(row, media)
        Right(media)

  private def place(row: SessionRow, messageId: MessageId, media: String): Either[UploadRefusal, AttachedUpload] =
    files.attach(draftOf(row, messageId, media), blobs.storageKind, blobs.placedKey(FileId(row.id))) match
      case Right(stored) =>
        deleteOwned(row)
        Right(AttachedUpload(RoomId(row.roomId), stored))
      case Left(FileRefusal.TooMany) => Left(UploadRefusal.TooMany)
      case Left(_) => Left(UploadRefusal.Denied)

  private def discard(row: SessionRow, refusal: UploadRefusal): Either[UploadRefusal, Nothing] =
    blobs.deleteObject(row.id)
    deleteOwned(row)
    Left(refusal)

  private def abortStored(row: SessionRow): Unit =
    blobs.abortUpload(uploadOf(row))
    deleteOwned(row)

  private def drop(draft: SessionDraft): Unit =
    blobs.abortUpload(draft.located)
    store.transact { sql =>
      sql.update(DeleteSql, statement => bindKey(statement, draft.located.key, draft.accountId))
      ()
    }

  private def tryAbort(row: SessionRow): Option[Throwable] =
    try
      abortStored(row)
      None
    catch
      case failure: IOException => Some(failure)
      case failure: SQLException => Some(failure)

  private def rethrow(failures: Vector[Throwable]): Unit =
    failures.headOption match
      case Some(failure) => throw failure
      case None => ()

  private def openedOf(draft: SessionDraft): OpenedUpload =
    OpenedUpload(draft.located.key, draft.partSize, PartPlan.partCount(draft.request.byteSize))

  private def draftOf(row: SessionRow, messageId: MessageId, media: String): FileDraft =
    FileDraft(
      UploadTarget(FileId(row.id), RoomId(row.roomId), messageId, AccountId(row.accountId)),
      row.originalName,
      media,
      row.byteSize,
    )

  private def uploadOf(row: SessionRow): BlobUpload =
    BlobUpload(row.id, row.storageUploadId)

  private def cutoff(nowMillis: Long): Long =
    if nowMillis < policy.caps.idleMillis then 0L else nowMillis - policy.caps.idleMillis

  private def usedBytes(sql: Sql, accountId: AccountId): Long =
    sql.query(UsedSql, statement => bindAccount(statement, accountId), readLong)

  private def markAssembled(row: SessionRow, nowMillis: Long): Unit =
    store.transact { sql =>
      val updated = sql.update(MarkSql, statement => bindMark(statement, row, nowMillis))
      if updated != 1 then throw new SQLException("Upload session was not marked assembled.")
    }

  private def saveMedia(row: SessionRow, media: String): Unit =
    store.transact { sql =>
      val updated = sql.update(MediaSql, statement => bindMedia(statement, row, media))
      if updated != 1 then throw new SQLException("Upload session lost its media type.")
    }

  private def deleteOwned(row: SessionRow): Unit =
    store.transact { sql =>
      sql.update(DeleteSql, statement => bindKey(statement, row.id, AccountId(row.accountId)))
      ()
    }

  private def touchRow(sql: Sql, row: SessionRow, nowMillis: Long): Unit =
    sql.update(TouchSql, statement => bindTouch(statement, row, nowMillis))
    ()

  private def load(sql: Sql, accountId: AccountId, uploadId: FileId): Option[SessionRow] =
    sql.query(SelectSql, statement => bindKey(statement, uploadId.text, accountId), oneRow)

  private def oneRow(rows: ResultSet): Option[SessionRow] =
    if rows.next() then Some(sessionFrom(rows)) else None

  private def staleRows(sql: Sql, cutoffMillis: Long): Vector[SessionRow] =
    sql.query(SelectStaleSql, statement => statement.setLong(1, cutoffMillis), readRows)

  private def readRows(rows: ResultSet): Vector[SessionRow] =
    readMore(rows, Nil).reverse.toVector

  @tailrec
  private def readMore(rows: ResultSet, loaded: List[SessionRow]): List[SessionRow] =
    if !rows.next() then loaded else readMore(rows, sessionFrom(rows) :: loaded)

  private def readLong(rows: ResultSet): Long =
    if rows.next() then rows.getLong(1) else 0L

  private def bindInsert(statement: PreparedStatement, draft: SessionDraft): Unit =
    statement.setString(1, draft.located.key)
    statement.setString(2, draft.accountId.text)
    statement.setString(3, draft.request.roomId.text)
    statement.setString(4, FileName.downloadName(draft.request.name))
    statement.setLong(5, draft.request.byteSize)
    bindInsertTail(statement, draft)

  private def bindInsertTail(statement: PreparedStatement, draft: SessionDraft): Unit =
    statement.setLong(6, draft.partSize)
    statement.setString(7, draft.located.uploadId)
    statement.setLong(8, draft.nowMillis)
    statement.setLong(9, draft.nowMillis)
    statement.setString(10, draft.request.roomId.text)
    statement.setString(11, draft.accountId.text)

  private def bindAccount(statement: PreparedStatement, accountId: AccountId): Unit =
    statement.setString(1, accountId.text)
    statement.setString(2, accountId.text)

  private def bindKey(statement: PreparedStatement, id: String, accountId: AccountId): Unit =
    statement.setString(1, id)
    statement.setString(2, accountId.text)

  private def bindMark(statement: PreparedStatement, row: SessionRow, nowMillis: Long): Unit =
    statement.setLong(1, nowMillis)
    statement.setString(2, row.id)
    statement.setString(3, row.accountId)

  private def bindMedia(statement: PreparedStatement, row: SessionRow, media: String): Unit =
    statement.setString(1, media)
    statement.setString(2, row.id)
    statement.setString(3, row.accountId)

  private def sessionFrom(rows: ResultSet): SessionRow =
    SessionRow(
      rows.getString(1),
      rows.getString(2),
      rows.getString(3),
      rows.getString(4),
      rows.getLong(5),
      rows.getLong(6),
      rows.getString(7),
      rows.getInt(8) == 1,
      rows.getString(9),
      rows.getLong(10),
    )

  private val InsertSql: String =
    "INSERT INTO uploads(id, account_id, room_id, original_name, byte_size, part_size, storage_upload_id, " +
      "assembled, media_type, created_at, touched_at) SELECT ?, ?, ?, ?, ?, ?, ?, 0, '', ?, ? WHERE EXISTS (" +
      "SELECT 1 FROM memberships WHERE room_id = ? AND account_id = ?)"
  private val SelectSql: String =
    "SELECT id, account_id, room_id, original_name, byte_size, part_size, storage_upload_id, assembled, " +
      "media_type, touched_at FROM uploads WHERE id = ? AND account_id = ?"
  private val SelectStaleSql: String =
    "SELECT id, account_id, room_id, original_name, byte_size, part_size, storage_upload_id, assembled, " +
      "media_type, touched_at FROM uploads WHERE touched_at < ? ORDER BY touched_at"
  private val UsedSql: String =
    "SELECT COALESCE((SELECT SUM(f.byte_size) FROM message_files f JOIN messages m ON m.id = f.message_id " +
      "WHERE m.author_id = ?), 0) + COALESCE((SELECT SUM(byte_size) FROM uploads WHERE account_id = ?), 0)"
  private val TouchSql: String = "UPDATE uploads SET touched_at = ? WHERE id = ? AND account_id = ?"
  private val MarkSql: String =
    "UPDATE uploads SET assembled = 1, touched_at = ? WHERE id = ? AND account_id = ?"
  private val MediaSql: String = "UPDATE uploads SET media_type = ? WHERE id = ? AND account_id = ?"
  private val DeleteSql: String = "DELETE FROM uploads WHERE id = ? AND account_id = ?"

  private def bindTouch(statement: PreparedStatement, row: SessionRow, nowMillis: Long): Unit =
    statement.setLong(1, nowMillis)
    statement.setString(2, row.id)
    statement.setString(3, row.accountId)

  private final case class Planned(fileId: FileId, partSize: Long)
  private final case class SessionDraft(
    accountId: AccountId,
    request: UploadRequest.Create,
    located: BlobUpload,
    partSize: Long,
    nowMillis: Long,
  )
  private final case class SessionRow(
    id: String,
    accountId: String,
    roomId: String,
    originalName: String,
    byteSize: Long,
    partSize: Long,
    storageUploadId: String,
    assembled: Boolean,
    mediaType: String,
    touchedAt: Long,
  )
  private enum Access:
    case Open(row: SessionRow)
    case Stale(row: SessionRow)
    case Absent
