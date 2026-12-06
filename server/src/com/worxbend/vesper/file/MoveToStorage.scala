package com.worxbend.vesper.file

import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.sql.PreparedStatement
import java.sql.ResultSet

import scala.annotation.tailrec

import com.worxbend.vesper.Store

/** Copies each disk file into object storage. A second run finds no disk rows left to copy. */
final class MoveToStorage(store: Store, disk: FileDisk, objects: ObjectArchive):
  def run(): MoveReport =
    val (pending, unchanged) = snapshot()
    val outcomes = pending.map(moveOne)
    MoveReport(outcomes.count(_.isRight), unchanged, failures(outcomes))

  private def snapshot(): (Vector[DiskFile], Int) =
    store.read { sql =>
      val pending = sql.query(SelectDisk, _ => (), readDisk)
      val unchanged = sql.query(CountStored, _ => (), readCount)
      (pending, unchanged)
    }

  private def moveOne(row: DiskFile): Either[MoveFailure, String] =
    locate(row) match
      case Left(failure) => Left(failure)
      case Right(path) => copyVerified(row, path)

  private def locate(row: DiskFile): Either[MoveFailure, Path] =
    disk.readablePublished(FileId(row.id)) match
      case Left(reason) => Left(MoveFailure(row.id, reason))
      case Right(path) if Files.size(path) != row.byteSize => Left(MoveFailure(row.id, SizeMismatch))
      case Right(path) => Right(path)

  private def copyVerified(row: DiskFile, path: Path): Either[MoveFailure, String] =
    written(row, path) match
      case Left(failure) => Left(failure)
      case Right(digest) => checked(row, digest)

  private def written(row: DiskFile, path: Path): Either[MoveFailure, String] =
    digestOf(row, path) match
      case Left(failure) => Left(failure)
      case Right(digest) => putCopy(row, path, digest)

  private def digestOf(row: DiskFile, path: Path): Either[MoveFailure, String] =
    try Right(Digests.sha256(path))
    catch case _: IOException => Left(MoveFailure(row.id, DiskUnreadable))

  // SDK failures can echo the request. The report keeps a fixed reason.
  private def putCopy(row: DiskFile, path: Path, digest: String): Either[MoveFailure, String] =
    try
      objects.putFromPath(row.id, path)
      Right(digest)
    catch case _: IOException => Left(MoveFailure(row.id, StorageFailed))

  private def checked(row: DiskFile, digest: String): Either[MoveFailure, String] =
    verify(row, digest) match
      case Left(failure) => Left(failure)
      case Right(_) => commit(row)

  private def verify(row: DiskFile, digest: String): Either[MoveFailure, Unit] =
    try
      if matches(row, digest) then Right(()) else reject(row.id)
    catch case _: IOException => Left(MoveFailure(row.id, StorageFailed))

  private def matches(row: DiskFile, digest: String): Boolean =
    objects.objectSize(row.id) == row.byteSize && objects.objectSha256(row.id) == digest

  private def reject(fileId: String): Either[MoveFailure, Unit] =
    objects.deleteObject(fileId)
    Left(MoveFailure(fileId, CopyMismatch))

  // Flip the row before deleting the disk name, so a crash still leaves one readable copy.
  private def commit(row: DiskFile): Either[MoveFailure, String] =
    if markStored(row) then stored(row) else abandoned(row.id)

  private def stored(row: DiskFile): Either[MoveFailure, String] =
    disk.deletePublished(FileId(row.id))
    Right(row.id)

  private def abandoned(fileId: String): Either[MoveFailure, String] =
    objects.deleteObject(fileId)
    Left(MoveFailure(fileId, RowChanged))

  private def markStored(row: DiskFile): Boolean =
    store.transact { sql =>
      sql.update(MarkStored, statement => bindMark(statement, row)) == 1
    }

  private def bindMark(statement: PreparedStatement, row: DiskFile): Unit =
    statement.setString(1, row.id)
    statement.setString(2, row.id)
    statement.setLong(3, row.byteSize)

  private def readDisk(rows: ResultSet): Vector[DiskFile] =
    collectDisk(rows, Nil).reverse.toVector

  @tailrec
  private def collectDisk(rows: ResultSet, loaded: List[DiskFile]): List[DiskFile] =
    if !rows.next() then loaded
    else collectDisk(rows, DiskFile(rows.getString(1), rows.getLong(2)) :: loaded)

  private def readCount(rows: ResultSet): Int =
    if rows.next() then asCount(rows.getLong(1)) else 0

  private def asCount(count: Long): Int =
    if count < 0 || count > Int.MaxValue then overflow(count) else count.toInt

  private def overflow(count: Long): Nothing =
    throw new IllegalStateException("File count " + count + " does not fit in the report.")

  private def failures(outcomes: Vector[Either[MoveFailure, String]]): Vector[MoveFailure] =
    outcomes.flatMap(failureOnly)

  private def failureOnly(outcome: Either[MoveFailure, String]): Vector[MoveFailure] =
    outcome match
      case Left(failure) => Vector(failure)
      case Right(_) => Vector.empty

  private val SelectDisk: String =
    "SELECT id, byte_size FROM message_files WHERE storage = 'disk' ORDER BY id"
  private val CountStored: String = "SELECT COUNT(*) FROM message_files WHERE storage = 's3'"
  private val MarkStored: String =
    "UPDATE message_files SET storage = 's3', storage_key = ? WHERE id = ? AND storage = 'disk' AND byte_size = ?"
  private val DiskUnreadable: String = "disk file unreadable"
  private val StorageFailed: String = "storage copy failed"
  private val CopyMismatch: String = "stored copy does not match"
  private val RowChanged: String = "file row changed before it was stored"
  private val SizeMismatch: String = "size does not match the row"

  private final case class DiskFile(id: String, byteSize: Long)
