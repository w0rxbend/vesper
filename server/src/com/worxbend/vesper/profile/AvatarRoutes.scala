package com.worxbend.vesper.profile

import java.nio.file.OpenOption
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE
import java.nio.file.StandardOpenOption.TRUNCATE_EXISTING
import java.nio.file.StandardOpenOption.WRITE
import java.util.UUID

import org.apache.pekko.http.scaladsl.model.ContentType
import org.apache.pekko.http.scaladsl.model.EntityStreamSizeException
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpHeader
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.MediaTypes
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.model.headers.RawHeader
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.ExceptionHandler
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.RequestContext
import org.apache.pekko.http.scaladsl.server.Route
import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.scaladsl.FileIO
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.file.FileDisk
import com.worxbend.vesper.file.FileId
import com.worxbend.vesper.file.FileSniff
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.TokenBucket

import scala.util.Failure
import scala.util.Success
import scala.util.Try

/**
 * PUT and DELETE /api/account/avatar, and GET /api/avatars/{accountId}.
 *
 * An upload is a multipart form with a `file` field or the raw image as the body.
 * It is streamed to a staging file under a generated id, capped at 2 MiB, and kept
 * only when its leading bytes are PNG, JPEG or WebP, whatever the browser claimed
 * (the rule ADR 0003 sets for room files). The image is served back only to
 * accounts that may see it, with an ETag (the file id) and a private one-day cache.
 */
final class AvatarRoutes(api: ApiSupport, avatars: Avatars, disk: FileDisk, uploadBudget: TokenBucket):
  def route: Route =
    pathPrefix("api"):
      handleExceptions(sizeExceptions):
        concat(ownAvatar, servedAvatar)

  private def ownAvatar: Route =
    pathPrefix("account"):
      path("avatar"):
        concat(putAvatar, deleteAvatar)

  private def putAvatar: Route =
    put:
      api.withSession: account =>
        if !uploadBudget.tryTake(account.id.text, 1L, System.currentTimeMillis()) then complete(RateLimits.limited)
        else
          withSizeLimit(AvatarRoutes.MaxRequestBytes):
            extractRequestEntity: requestEntity =>
              val mediaType = requestEntity.contentType.mediaType
              if mediaType.isMultipart && mediaType.subType == "form-data" then
                fileUpload(FieldName): (_, bytes) =>
                  stage(account.id, bytes)
              else stage(account.id, requestEntity.dataBytes)

  private def deleteAvatar: Route =
    delete:
      api.withSession: account =>
        api.completeOnDatabase(cleared(account.id))

  private def servedAvatar: Route =
    pathPrefix("avatars"):
      path(PathMatchers.JavaUUID): targetId =>
        get:
          api.withSession: viewer =>
            optionalHeaderValueByName("If-None-Match"): ifNoneMatch =>
              api.completeOnDatabase(served(viewer.id, AccountId(targetId.toString), ifNoneMatch))

  private def stage(accountId: AccountId, bytes: Source[ByteString, Any]): Route =
    extractRequestContext: context =>
      val fileId = FileId(UUID.randomUUID().toString)
      val written = writeStaged(fileId, bytes, context)
      // Size check, sniffing, the database update and file moves block; they run on the database pool.
      onComplete(written): finished =>
        api.completeOnDatabase(afterWrite(accountId, fileId, finished))

  private def writeStaged(fileId: FileId, bytes: Source[ByteString, Any], context: RequestContext) =
    bytes.runWith(FileIO.toPath(disk.stagingPath(fileId), WriteOptions))(using context.materializer)

  private def afterWrite(accountId: AccountId, fileId: FileId, finished: Try[IOResult]): HttpResponse =
    finished.flatMap(_.status) match
      case Failure(failure) =>
        disk.discard(fileId)
        if isTooLarge(failure) then tooLarge else throw failure
      case Success(_) =>
        if disk.stagedSize(fileId) > AvatarRoutes.MaxBytes then discarded(fileId, tooLarge)
        else
          AvatarRoutes.imageType(disk.prefix(fileId)) match
            case None => discarded(fileId, unsupported)
            case Some(mediaType) => stored(accountId, StoredAvatar(fileId.text, mediaType))

  // The file is in place before the row points at it; the replaced file goes only after the commit.
  private def stored(accountId: AccountId, avatar: StoredAvatar): HttpResponse =
    val fileId = FileId(avatar.fileId)
    disk.publish(fileId)
    val previous =
      try avatars.replace(accountId, avatar)
      catch
        case failure: Exception =>
          disk.discard(fileId)
          throw failure
    previous.foreach(old => disk.discard(FileId(old)))
    val url = AccountCard.avatarUrl(accountId, Some(avatar.fileId)).getOrElse("")
    ApiSupport.ok(ujson.Obj("avatarUrl" -> url).render())

  private def cleared(accountId: AccountId): HttpResponse =
    avatars.clear(accountId).foreach(old => disk.discard(FileId(old)))
    HttpResponse(StatusCodes.NoContent)

  private def served(viewerId: AccountId, targetId: AccountId, ifNoneMatch: Option[String]): HttpResponse =
    avatars.visible(viewerId, targetId) match
      case None => notFound
      case Some(avatar) =>
        val tag = "\"" + avatar.fileId + "\""
        val cacheHeaders = List(RawHeader("ETag", tag), CachePrivateDay)
        if ifNoneMatch.exists(matches(_, tag)) then HttpResponse(StatusCodes.NotModified, cacheHeaders)
        else
          disk.published(FileId(avatar.fileId)) match
            case None => notFound
            case Some(path) => image(avatar, path, cacheHeaders)

  private def image(avatar: StoredAvatar, path: Path, cacheHeaders: List[HttpHeader]): HttpResponse =
    HttpResponse(
      StatusCodes.OK,
      SandboxPolicy :: cacheHeaders,
      HttpEntity.fromPath(contentType(avatar.mediaType), path, ChunkBytes),
    )

  // If-None-Match may list several tags, weak or strong, or "*".
  private def matches(header: String, tag: String): Boolean =
    header.split(',').map(_.trim.stripPrefix("W/")).exists(candidate => candidate == tag || candidate == "*")

  private def contentType(mediaType: String): ContentType =
    mediaType match
      case FileSniff.Png => MediaTypes.`image/png`.toContentType
      case FileSniff.Jpeg => MediaTypes.`image/jpeg`.toContentType
      case FileSniff.Webp => MediaTypes.`image/webp`.toContentType
      case _ => throw IllegalStateException("Stored avatar has an unknown media type.")

  private def discarded(fileId: FileId, answer: HttpResponse): HttpResponse =
    disk.discard(fileId)
    answer

  private def sizeExceptions: ExceptionHandler =
    ExceptionHandler:
      case _: EntityStreamSizeException => complete(tooLarge)

  private def isTooLarge(failure: Throwable): Boolean =
    failure match
      case _: EntityStreamSizeException => true
      case other => other.getCause.isInstanceOf[EntityStreamSizeException]

  private def notFound: HttpResponse =
    ApiError.response(StatusCodes.NotFound, "not_found", "No avatar.")

  private def tooLarge: HttpResponse =
    ApiError.response(StatusCodes.ContentTooLarge, "too_large", "An avatar is at most 2 MiB.")

  private def unsupported: HttpResponse =
    ApiError.response(StatusCodes.UnsupportedMediaType, "unsupported_type", UnsupportedMessage)

  private val UnsupportedMessage: String = "An avatar must be a PNG, JPEG or WebP image."
  private val FieldName: String = "file"
  private val ChunkBytes: Int = 8192
  private val WriteOptions: Set[OpenOption] = Set(CREATE, WRITE, TRUNCATE_EXISTING)
  private val CachePrivateDay: RawHeader = RawHeader("Cache-Control", "private, max-age=86400")
  private val SandboxPolicy: RawHeader = RawHeader("Content-Security-Policy", "sandbox; default-src 'none'")

object AvatarRoutes:
  val MaxBytes: Long = 2L * 1024L * 1024L
  /** Room for the multipart boundary and part headers around the largest image. */
  val MaxRequestBytes: Long = MaxBytes + 64L * 1024L

  /** The sniffed type when the leading bytes are one of the three avatar formats. */
  def imageType(leading: Array[Byte]): Option[String] =
    FileSniff.mediaType(leading).toOption.filter(Set(FileSniff.Png, FileSniff.Jpeg, FileSniff.Webp).contains)
