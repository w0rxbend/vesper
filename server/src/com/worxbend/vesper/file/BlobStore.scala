package com.worxbend.vesper.file

import org.apache.pekko.http.scaladsl.model.ContentType
import org.apache.pekko.http.scaladsl.model.ResponseEntity
import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import scala.concurrent.Future

/** Message-file bytes. Callers outside this package never see a disk path. */
trait BlobStore:
  def writeStaged(fileId: FileId, bytes: Source[ByteString, Any])(using Materializer): Future[IOResult]
  def stagedSize(fileId: FileId): Long
  def prefix(fileId: FileId): Array[Byte]
  def publish(fileId: FileId): Unit
  def discard(fileId: FileId): Unit
  def publishedEntity(fileId: FileId, contentType: ContentType, chunkBytes: Int): Option[ResponseEntity]

  /** `disk` or `s3`, stored on the file row. */
  def storageKind: String

  /** Storage key for a placed file. Disk leaves this empty because the file id is the name. */
  def placedKey(fileId: FileId): String

  /** Starts a multipart upload. Returns the storage service's upload id. */
  def beginUpload(key: String): String

  def writePart(
    upload: BlobUpload,
    number: Int,
    byteCount: Long,
    bytes: Source[ByteString, Any],
  )(using Materializer): Future[String]

  def listParts(upload: BlobUpload): Vector[StoredPart]
  def completeUpload(upload: BlobUpload, parts: Vector[StoredPart]): Unit
  def abortUpload(upload: BlobUpload): Unit

  /** Byte length of a finished object. Missing objects throw. */
  def objectSize(key: String): Long

  /** Finished object length, or absence when the object is not there yet. */
  def objectBytes(key: String): Option[Long]

  def objectLeading(key: String, byteCount: Int): Array[Byte]
  def deleteObject(key: String): Unit

  /** Presigned PUT for one part. The URL is for the browser only and is never logged. */
  def presignPart(upload: BlobUpload, number: Int): String

  /**
   * Presigned GET for one object, or absence when this deployment streams the bytes.
   * The URL is for the browser only and is never logged.
   */
  def presignGet(key: String, disposition: String, contentType: String): Option[String]

  /** Releases storage clients. Disk storage has nothing to close. */
  def close(): Unit = ()
