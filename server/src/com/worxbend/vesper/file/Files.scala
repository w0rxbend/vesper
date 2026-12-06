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
import com.worxbend.vesper.room.Rooms

final class Files(store: Store, rooms: Rooms, blobs: BlobStore):
  def isMember(accountId: AccountId, roomId: RoomId): Boolean =
    store.read(sql => rooms.isMember(sql, roomId, accountId))

  /** Attaches a file whose bytes are already at the published key. Does not publish or discard them. */
  def attach(draft: FileDraft, storage: String, storageKey: String): Either[FileRefusal, StoredFile] =
    store.transact(sql => insertStored(sql, draft, storage, storageKey))

  def save(draft: FileDraft): Either[FileRefusal, StoredFile] =
    val inserted =
      try store.transact(sql => insert(sql, draft))
      catch
        case failure: SQLException =>
          blobs.discard(draft.target.fileId)
          throw failure
    inserted match
      case Left(refusal) =>
        blobs.discard(draft.target.fileId)
        Left(refusal)
      case Right(stored) => publish(stored)

  def open(accountId: AccountId, fileId: FileId): Either[FileRefusal, StoredFile] =
    store.read(sql => findForMember(sql, accountId, fileId))

  def attachedTo(sql: Sql, messageIds: Vector[MessageId]): Vector[AttachedFile] =
    if messageIds.isEmpty then Vector.empty
    else queryAttached(sql, messageIds)

  def detach(sql: Sql, messageId: MessageId): Vector[FileId] =
    val attached = idsOf(sql, messageId)
    sql.update(DeleteForMessage, statement => statement.setString(1, messageId.text))
    attached

  def discard(storedIds: Vector[FileId]): Unit =
    storedIds.foreach(blobs.discard)

  // Files attach only to the uploader's own text message in a room they belong to,
  // so nobody can put a file under another member's name or on a call line.
  private val InsertFile: String =
    "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size) " +
      "SELECT ?, ?, ?, ?, ? WHERE EXISTS (" +
      "SELECT 1 FROM messages WHERE id = ? AND room_id = ? AND author_id = ? AND kind = 'text') AND EXISTS (" +
      "SELECT 1 FROM memberships WHERE room_id = ? AND account_id = ?)"
  private val InsertStored: String =
    "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size, storage, storage_key) " +
      "SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (" +
      "SELECT 1 FROM messages WHERE id = ? AND room_id = ? AND author_id = ? AND kind = 'text') AND EXISTS (" +
      "SELECT 1 FROM memberships WHERE room_id = ? AND account_id = ?)"
  private val CountForMessage: String = "SELECT COUNT(*) FROM message_files WHERE message_id = ?"
  private val SelectForMember: String =
    "SELECT f.id, f.message_id, f.original_name, f.media_type, f.byte_size " +
      "FROM message_files f JOIN messages msg ON msg.id = f.message_id " +
      "JOIN memberships mem ON mem.room_id = msg.room_id WHERE f.id = ? AND mem.account_id = ?"
  private val SelectAttachedPrefix: String =
    "SELECT message_id, id, original_name, media_type, byte_size FROM message_files WHERE message_id IN ("
  private val SelectAttachedSuffix: String = ") ORDER BY rowid"
  private val DeleteFile: String = "DELETE FROM message_files WHERE id = ?"
  private val SelectIds: String = "SELECT id FROM message_files WHERE message_id = ?"
  private val DeleteForMessage: String = "DELETE FROM message_files WHERE message_id = ?"

  private def publish(stored: StoredFile): Either[FileRefusal, StoredFile] =
    try
      blobs.publish(stored.id)
      Right(stored)
    catch case failure: IOException => compensate(stored.id, failure)

  private def compensate(fileId: FileId, failure: IOException): Nothing =
    try deleteRow(fileId)
    catch case cleanup: SQLException => failure.addSuppressed(cleanup)
    try blobs.discard(fileId)
    catch case cleanup: IOException => failure.addSuppressed(cleanup)
    throw failure

  private def deleteRow(fileId: FileId): Unit =
    store.transact { sql =>
      sql.update(DeleteFile, statement => statement.setString(1, fileId.text))
      ()
    }

  // The count and the insert share one write transaction, so parallel uploads
  // cannot push a message past the cap.
  private def insert(sql: Sql, draft: FileDraft): Either[FileRefusal, StoredFile] =
    if attachedCount(sql, draft.target.messageId) >= FileLimits.FilesPerMessage then Left(FileRefusal.TooMany)
    else
      val inserted = sql.update(InsertFile, statement => bindInsert(statement, draft))
      if inserted == 1 then Right(storedOf(draft)) else Left(FileRefusal.Denied)

  private def insertStored(
    sql: Sql,
    draft: FileDraft,
    storage: String,
    storageKey: String,
  ): Either[FileRefusal, StoredFile] =
    if attachedCount(sql, draft.target.messageId) >= FileLimits.FilesPerMessage then Left(FileRefusal.TooMany)
    else placed(sql, draft, storage, storageKey)

  private def placed(
    sql: Sql,
    draft: FileDraft,
    storage: String,
    storageKey: String,
  ): Either[FileRefusal, StoredFile] =
    val inserted = sql.update(InsertStored, statement => bindStored(statement, draft, storage, storageKey))
    if inserted == 1 then Right(storedOf(draft)) else Left(FileRefusal.Denied)

  private def attachedCount(sql: Sql, messageId: MessageId): Long =
    sql.query(CountForMessage, statement => statement.setString(1, messageId.text), readCount)

  private def readCount(rows: ResultSet): Long =
    if rows.next() then rows.getLong(1) else 0L

  private def findForMember(sql: Sql, accountId: AccountId, fileId: FileId): Either[FileRefusal, StoredFile] =
    sql.query(SelectForMember, statement => bindOpen(statement, fileId, accountId), readOne) match
      case Some(stored) => Right(stored)
      case None => Left(FileRefusal.Denied)

  private def idsOf(sql: Sql, messageId: MessageId): Vector[FileId] =
    sql.query(SelectIds, statement => statement.setString(1, messageId.text), readIds)

  private def readIds(rows: ResultSet): Vector[FileId] =
    readIdRows(rows, Nil).reverse.toVector

  @tailrec
  private def readIdRows(rows: ResultSet, loaded: List[FileId]): List[FileId] =
    if !rows.next() then loaded
    else readIdRows(rows, FileId(rows.getString(1)) :: loaded)

  private def queryAttached(sql: Sql, messageIds: Vector[MessageId]): Vector[AttachedFile] =
    val marks = List.fill(messageIds.length)("?").mkString(",")
    val sqlText = SelectAttachedPrefix + marks + SelectAttachedSuffix
    sql.query(sqlText, statement => bindMessages(statement, messageIds), readAttached)

  private def bindStored(
    statement: PreparedStatement,
    draft: FileDraft,
    storage: String,
    storageKey: String,
  ): Unit =
    statement.setString(1, draft.target.fileId.text)
    statement.setString(2, draft.target.messageId.text)
    statement.setString(3, draft.originalName)
    statement.setString(4, draft.mediaType)
    statement.setLong(5, draft.byteSize)
    bindStoredTail(statement, draft, storage, storageKey)

  private def bindStoredTail(
    statement: PreparedStatement,
    draft: FileDraft,
    storage: String,
    storageKey: String,
  ): Unit =
    statement.setString(6, storage)
    statement.setString(7, storageKey)
    statement.setString(8, draft.target.messageId.text)
    statement.setString(9, draft.target.roomId.text)
    statement.setString(10, draft.target.accountId.text)
    statement.setString(11, draft.target.roomId.text)
    statement.setString(12, draft.target.accountId.text)

  private def bindInsert(statement: PreparedStatement, draft: FileDraft): Unit =
    statement.setString(1, draft.target.fileId.text)
    statement.setString(2, draft.target.messageId.text)
    statement.setString(3, draft.originalName)
    statement.setString(4, draft.mediaType)
    statement.setLong(5, draft.byteSize)
    bindMessageRoom(statement, draft)

  private def bindMessageRoom(statement: PreparedStatement, draft: FileDraft): Unit =
    statement.setString(6, draft.target.messageId.text)
    statement.setString(7, draft.target.roomId.text)
    statement.setString(8, draft.target.accountId.text)
    statement.setString(9, draft.target.roomId.text)
    statement.setString(10, draft.target.accountId.text)

  private def bindOpen(statement: PreparedStatement, fileId: FileId, accountId: AccountId): Unit =
    statement.setString(1, fileId.text)
    statement.setString(2, accountId.text)

  private def bindMessages(statement: PreparedStatement, messageIds: Vector[MessageId]): Unit =
    bindMessageAt(statement, messageIds, 0)

  @tailrec
  private def bindMessageAt(statement: PreparedStatement, messageIds: Vector[MessageId], index: Int): Unit =
    if index == messageIds.length then ()
    else
      statement.setString(index + 1, messageIds(index).text)
      bindMessageAt(statement, messageIds, index + 1)

  private def readOne(rows: ResultSet): Option[StoredFile] =
    if !rows.next() then None else Some(storedFrom(rows))

  private def storedFrom(rows: ResultSet): StoredFile =
    StoredFile(
      FileId(rows.getString(1)),
      MessageId(rows.getString(2)),
      rows.getString(3),
      rows.getString(4),
      rows.getLong(5),
    )

  private def storedOf(draft: FileDraft): StoredFile =
    StoredFile(draft.target.fileId, draft.target.messageId, draft.originalName, draft.mediaType, draft.byteSize)

  private def readAttached(rows: ResultSet): Vector[AttachedFile] =
    readAttachedRows(rows, Nil).reverse.toVector

  @tailrec
  private def readAttachedRows(rows: ResultSet, loaded: List[AttachedFile]): List[AttachedFile] =
    if !rows.next() then loaded
    else readAttachedRows(rows, attachedFrom(rows) :: loaded)

  private def attachedFrom(rows: ResultSet): AttachedFile =
    AttachedFile(
      MessageId(rows.getString(1)),
      FileId(rows.getString(2)),
      rows.getString(3),
      rows.getString(4),
      rows.getLong(5),
    )
