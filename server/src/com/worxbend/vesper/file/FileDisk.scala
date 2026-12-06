package com.worxbend.vesper.file

import java.nio.file.OpenOption
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption.CREATE
import java.nio.file.StandardOpenOption.TRUNCATE_EXISTING
import java.nio.file.StandardOpenOption.WRITE

import org.apache.pekko.http.scaladsl.model.ContentType
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.ResponseEntity
import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.FileIO
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import scala.concurrent.Future

/** Bytes for one id in the files directory next to the database. Callers outside this package never see a path. */
final class FileDisk private[file] (directory: Path):
  private[file] def filesRoot: Path = directory

  def writeStaged(fileId: FileId, bytes: Source[ByteString, Any])(using Materializer): Future[IOResult] =
    bytes.runWith(FileIO.toPath(stagingPath(fileId), WriteOptions))

  def stagedSize(fileId: FileId): Long =
    java.nio.file.Files.size(child(fileId.text + PartSuffix))

  def prefix(fileId: FileId): Array[Byte] =
    val input = java.nio.file.Files.newInputStream(child(fileId.text + PartSuffix))
    try input.readNBytes(PrefixBytes)
    finally input.close()

  def publish(fileId: FileId): Unit =
    java.nio.file.Files.move(
      child(fileId.text + PartSuffix),
      child(fileId.text),
      StandardCopyOption.ATOMIC_MOVE,
    )

  def discard(fileId: FileId): Unit =
    deleteIfPresent(fileId.text + PartSuffix)
    deleteIfPresent(fileId.text)

  /**
   * Deletes staged uploads left behind when the process stopped mid-upload. Call it
   * once at startup, before any upload can be in flight.
   */
  def sweepStaged(): Unit =
    if java.nio.file.Files.isDirectory(directory) then
      val listing = java.nio.file.Files.newDirectoryStream(directory, "*" + PartSuffix)
      try listing.forEach(path => java.nio.file.Files.deleteIfExists(path))
      finally listing.close()

  def publishedEntity(fileId: FileId, contentType: ContentType, chunkBytes: Int): Option[ResponseEntity] =
    val path = child(fileId.text)
    if java.nio.file.Files.isRegularFile(path) then Some(HttpEntity.fromPath(contentType, path, chunkBytes))
    else None

  /** Refuses a symlink or a resolved path that is not directly inside this directory. */
  private[file] def readablePublished(fileId: FileId): Either[String, Path] =
    try opened(fileId)
    catch case _: IllegalStateException => Left(LeftDirectory)

  private def opened(fileId: FileId): Either[String, Path] =
    val path = child(fileId.text)
    if java.nio.file.Files.isSymbolicLink(path) then Left(LeftDirectory)
    else if !java.nio.file.Files.isRegularFile(path) then Left(MissingDisk)
    else Right(inside(path))

  private[file] def deletePublished(fileId: FileId): Unit =
    val path = child(fileId.text)
    if java.nio.file.Files.isSymbolicLink(path) then escaped()
    else if java.nio.file.Files.isRegularFile(path) then java.nio.file.Files.deleteIfExists(inside(path))
    else ()

  private def inside(path: Path): Path =
    val root = directory.toRealPath()
    val real = path.toRealPath()
    if real.getParent != root then escaped() else real

  private def deleteIfPresent(name: String): Unit =
    java.nio.file.Files.deleteIfExists(child(name))

  private def stagingPath(fileId: FileId): Path =
    java.nio.file.Files.createDirectories(directory)
    child(fileId.text + PartSuffix)

  private def child(name: String): Path =
    val root = directory.toAbsolutePath.normalize
    val target = root.resolve(name).normalize
    if target.getParent != root then escaped() else target

  private def escaped(): Nothing =
    throw IllegalStateException("File name left the files directory.")

  private val PartSuffix: String = ".part"
  private val PrefixBytes: Int = 512
  private val WriteOptions: Set[OpenOption] = Set(CREATE, WRITE, TRUNCATE_EXISTING)
  private val MissingDisk: String = "disk file missing"
  private val LeftDirectory: String = "disk file left the files directory"

object FileDisk:
  def forDatabase(database: Path): FileDisk =
    new FileDisk(directory(database))

  private def directory(database: Path): Path =
    database.toAbsolutePath.normalize.getParent.resolve(DirectoryName)

  private val DirectoryName: String = "files"
