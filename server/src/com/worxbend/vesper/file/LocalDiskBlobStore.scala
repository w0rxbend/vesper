package com.worxbend.vesper.file

import java.io.IOException

import org.apache.pekko.http.scaladsl.model.ContentType
import org.apache.pekko.http.scaladsl.model.ResponseEntity
import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import scala.concurrent.Future

/**
 * Message files on the disk directory avatars also use.
 * Sweeping that directory stays on FileDisk: a sweep here would delete avatar parts too.
 */
final class LocalDiskBlobStore(disk: FileDisk) extends BlobStore:
  private val parts = new DiskParts(disk.filesRoot)

  def writeStaged(fileId: FileId, bytes: Source[ByteString, Any])(using Materializer): Future[IOResult] =
    disk.writeStaged(fileId, bytes)

  def stagedSize(fileId: FileId): Long =
    disk.stagedSize(fileId)

  def prefix(fileId: FileId): Array[Byte] =
    disk.prefix(fileId)

  def publish(fileId: FileId): Unit =
    disk.publish(fileId)

  def discard(fileId: FileId): Unit =
    disk.discard(fileId)

  def publishedEntity(fileId: FileId, contentType: ContentType, chunkBytes: Int): Option[ResponseEntity] =
    disk.publishedEntity(fileId, contentType, chunkBytes)

  def storageKind: String = "disk"

  def placedKey(fileId: FileId): String = ""

  def beginUpload(key: String): String =
    parts.begin(key)

  def writePart(
    upload: BlobUpload,
    number: Int,
    byteCount: Long,
    bytes: Source[ByteString, Any],
  )(using Materializer): Future[String] =
    parts.write(upload.key, number, byteCount, bytes)

  def listParts(upload: BlobUpload): Vector[StoredPart] =
    parts.list(upload.key)

  def completeUpload(upload: BlobUpload, storedParts: Vector[StoredPart]): Unit =
    parts.complete(upload.key, storedParts)

  def abortUpload(upload: BlobUpload): Unit =
    parts.abort(upload.key)

  def objectSize(key: String): Long =
    objectBytes(key).getOrElse(throw new IOException("Object is missing."))

  def objectBytes(key: String): Option[Long] =
    parts.objectBytes(key)

  def objectLeading(key: String, byteCount: Int): Array[Byte] =
    parts.leading(key, byteCount)

  def deleteObject(key: String): Unit =
    parts.abort(key)

  def presignPart(upload: BlobUpload, number: Int): String =
    throw new IllegalStateException("Direct uploads require object storage.")

  def presignGet(key: String, disposition: String, contentType: String): Option[String] =
    None
