package com.worxbend.vesper.file

import java.io.OutputStream
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.UUID

import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.FileIO
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import scala.concurrent.ExecutionContext
import scala.concurrent.Future
import scala.jdk.CollectionConverters.IteratorHasAsScala
import scala.util.Failure
import scala.util.Success
import scala.util.Try

/** Multipart bytes under `files/uploads`, away from the `*.part` sweep. */
private[file] final class DiskParts(filesRoot: Path):
  def begin(key: String): String =
    val dir = sessionDir(key)
    Files.createDirectories(dir)
    Files.writeString(dir.resolve(IdName), key)
    key

  def write(key: String, partNumber: Int, byteCount: Long, bytes: Source[ByteString, Any])(using
    Materializer,
  ): Future[String] =
    val incoming = incomingPath(key, partNumber)
    Files.createDirectories(incoming.getParent)
    given ExecutionContext = summon[Materializer].executionContext
    bytes.runWith(FileIO.toPath(incoming, WriteOptions)).transform { outcome =>
      stored(key, partNumber, byteCount, incoming, outcome)
    }

  def list(key: String): Vector[StoredPart] =
    val dir = sessionDir(key)
    if !Files.isDirectory(dir) then Vector.empty
    else
      val listing = Files.newDirectoryStream(dir)
      try listing.iterator.asScala.flatMap(partOf).toVector.sortBy(_.number)
      finally listing.close()

  def complete(key: String, parts: Vector[StoredPart]): Unit =
    val incoming = published(key).resolveSibling(key + IncomingSuffix)
    Files.deleteIfExists(incoming)
    val output = Files.newOutputStream(incoming, CreateTruncate*)
    try parts.foreach(part => copyPart(key, part.number, output))
    finally output.close()
    Files.move(incoming, published(key), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    deleteTree(sessionDir(key))

  def abort(key: String): Unit =
    deleteTree(sessionDir(key))
    Files.deleteIfExists(published(key))
    Files.deleteIfExists(published(key).resolveSibling(key + IncomingSuffix))

  def objectBytes(key: String): Option[Long] =
    val path = published(key)
    if Files.isRegularFile(path) && !Files.isSymbolicLink(path) then Some(Files.size(path)) else None

  def leading(key: String, byteCount: Int): Array[Byte] =
    val input = Files.newInputStream(published(key))
    try input.readNBytes(byteCount)
    finally input.close()

  private def stored(
    key: String,
    partNumber: Int,
    byteCount: Long,
    incoming: Path,
    outcome: Try[IOResult],
  ): Try[String] =
    try
      outcome match
        case Success(written) if written.wasSuccessful && Files.size(incoming) == byteCount =>
          movePart(incoming, partPath(key, partNumber))
          Success(DiskParts.etag(partNumber, byteCount))
        case Success(written) if written.wasSuccessful => Failure(shortPart(incoming, byteCount))
        case Success(written) => failedIo(written)
        case Failure(failure) => Failure(failure)
    finally Files.deleteIfExists(incoming)

  private def movePart(incoming: Path, target: Path): Unit =
    Files.move(incoming, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    ()

  private def shortPart(incoming: Path, byteCount: Long): java.io.IOException =
    new java.io.IOException("Part was " + Files.size(incoming) + " bytes, not " + byteCount + ".")

  private def failedIo(written: IOResult): Try[String] =
    written.status match
      case Failure(failure) => Failure(failure)
      case Success(_) => Failure(new java.io.IOException("Part write failed."))

  private def copyPart(key: String, partNumber: Int, output: OutputStream): Unit =
    val path = partPath(key, partNumber)
    if Files.isSymbolicLink(path) || !Files.isRegularFile(path) then missing(partNumber)
    else
      val input = Files.newInputStream(path)
      try input.transferTo(output)
      finally input.close()

  private def missing(partNumber: Int): Nothing =
    throw new java.io.IOException("Part " + partNumber + " is missing.")

  private def partOf(path: Path): Option[StoredPart] =
    val name = path.getFileName.toString
    name.toIntOption.filter(number => number > 0 && Files.isRegularFile(path) && !Files.isSymbolicLink(path)) match
      case Some(number) =>
        val size = Files.size(path)
        Some(StoredPart(number, size, DiskParts.etag(number, size)))
      case None => None

  private def deleteTree(root: Path): Unit =
    if Files.isSymbolicLink(root) then Files.deleteIfExists(root)
    else if Files.isDirectory(root) then deleteChildren(root)
    else Files.deleteIfExists(root)

  private def deleteChildren(root: Path): Unit =
    val listing = Files.newDirectoryStream(root)
    try listing.forEach(path => deleteTree(path))
    finally listing.close()
    Files.deleteIfExists(root)

  private def incomingPath(key: String, partNumber: Int): Path =
    partPath(key, partNumber).resolveSibling(partNumber.toString + IncomingSuffix)

  private def partPath(key: String, partNumber: Int): Path =
    if partNumber <= 0 || partNumber > 10000 then escaped()
    else child(sessionDir(key), partNumber.toString)

  private def sessionDir(key: String): Path =
    child(sessions, requireKey(key))

  private def published(key: String): Path =
    child(filesRoot, requireKey(key))

  private def child(root: Path, name: String): Path =
    val base = root.toAbsolutePath.normalize
    val target = base.resolve(name).normalize
    if target.getParent != base then escaped() else target

  private def requireKey(key: String): String =
    val parsed =
      try UUID.fromString(key).toString
      catch case _: IllegalArgumentException => escaped()
    if parsed == key then parsed else escaped()

  private def escaped(): Nothing =
    throw new IllegalStateException("Upload path left the files directory.")

  private val UploadsDirectory: String = "uploads"
  private val sessions: Path = filesRoot.resolve(UploadsDirectory)
  private val WriteOptions: Set[java.nio.file.OpenOption] =
    Set(StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING)
  private val CreateTruncate: Seq[StandardOpenOption] =
    Seq(StandardOpenOption.CREATE, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING)
  private val IdName: String = "id"
  private val IncomingSuffix: String = ".incoming"

object DiskParts:
  def etag(partNumber: Int, byteCount: Long): String =
    "\"" + partNumber.toString + "-" + byteCount.toString + "\""
