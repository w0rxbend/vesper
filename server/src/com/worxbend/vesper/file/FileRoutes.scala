package com.worxbend.vesper.file

import java.util.UUID

import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.EntityStreamSizeException
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.ResponseEntity
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.model.headers.RawHeader
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.extractRequestContext
import org.apache.pekko.http.scaladsl.server.Directives.fileUpload
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.handleExceptions
import org.apache.pekko.http.scaladsl.server.Directives.onComplete
import org.apache.pekko.http.scaladsl.server.Directives.onSuccess
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.Directives.withRangeSupport
import org.apache.pekko.http.scaladsl.server.Directives.withRequestTimeout
import org.apache.pekko.http.scaladsl.server.Directives.withSizeLimit
import org.apache.pekko.http.scaladsl.server.ExceptionHandler
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.RequestContext
import org.apache.pekko.http.scaladsl.server.Route
import org.apache.pekko.http.scaladsl.server.directives.FileInfo
import org.apache.pekko.stream.IOResult
import org.apache.pekko.stream.scaladsl.Sink
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.Account
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.UploadBudget
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.socket.SharedFile

import scala.concurrent.duration.DurationInt
import scala.concurrent.duration.FiniteDuration
import scala.util.Failure
import scala.util.Success
import scala.util.Try

import upickle.default.ReadWriter
import upickle.default.write

final class FileRoutes(
  api: ApiSupport,
  files: Files,
  blobs: BlobStore,
  uploadBudget: UploadBudget,
  onStored: SharedFile => Unit,
):
  def route: Route =
    pathPrefix("api"):
      handleExceptions(sizeExceptions):
        concat(uploadRoute, downloadRoute)

  private def uploadRoute: Route =
    pathPrefix("rooms"):
      pathPrefix(PathMatchers.JavaUUID): roomId =>
        pathPrefix("messages"):
          pathPrefix(PathMatchers.JavaUUID): messageId =>
            path("files"):
              post:
                api.withSession: account =>
                  receive(account, roomId, messageId)

  private def downloadRoute: Route =
    pathPrefix("files"):
      path(PathMatchers.JavaUUID): fileId =>
        get:
          api.withSession: account =>
            deliver(account.id, fileId)

  private def deliver(accountId: AccountId, fileId: UUID): Route =
    onSuccess(api.onDatabase(prepared(accountId, fileId))):
      case Left(response) => complete(response)
      case Right(ready) => send(ready)

  private def prepared(accountId: AccountId, fileId: UUID): Either[HttpResponse, ReadyFile] =
    files.open(accountId, FileId(fileId.toString)) match
      case Left(refusal) => Left(refusalResponse(refusal))
      case Right(stored) => Right(readyOf(stored))

  private def readyOf(stored: StoredFile): ReadyFile =
    val mediaType = DownloadHeaders.servedType(stored.mediaType)
    val signed = blobs.presignGet(stored.id.text, dispositionValue(stored), mediaType)
    ReadyFile(stored, signed)

  private def send(ready: ReadyFile): Route =
    ready.signedUrl match
      case Some(url) => complete(redirectTo(url))
      case None => withRangeSupport(complete(stream(ready.stored)))

  private def redirectTo(url: String): HttpResponse =
    if headerSafe(url) then found(url)
    else throw IllegalStateException("Presigned download URL cannot be a header.")

  private def found(url: String): HttpResponse =
    HttpResponse(StatusCodes.Found, scala.collection.immutable.Seq(RawHeader("Location", url)))

  private def headerSafe(url: String): Boolean =
    url.nonEmpty && url.forall(ch => ch != '\r' && ch != '\n' && ch != '\u0000')

  private def stream(stored: StoredFile): HttpResponse =
    blobs.publishedEntity(stored.id, DownloadHeaders.bodyType(stored.mediaType), ChunkBytes) match
      case None => denied
      case Some(entity) => fileResponse(stored, entity)

  private def receive(account: Account, roomId: UUID, messageId: UUID): Route =
    onSuccess(api.onDatabase(files.isMember(account.id, RoomId(roomId.toString)))): member =>
      if member then acceptUpload(account, roomId, messageId)
      else complete(denied)

  private def acceptUpload(account: Account, roomId: UUID, messageId: UUID): Route =
    val intake = Intake(account.id, roomId, messageId)
    withRequestTimeout(UploadTimeout):
      withSizeLimit(FileLimits.MaxRequestBytes):
        fileUpload(FieldName): upload =>
          extractRequestContext: context =>
            storeUpload(intake, upload, context)

  private def storeUpload(
    intake: Intake,
    upload: (FileInfo, Source[ByteString, Any]),
    context: RequestContext,
  ): Route =
    val (metadata, bytes) = upload
    val staged = NamedUpload(newId(), FileName.downloadName(metadata.fileName))
    if FileName.isBlocked(staged.originalName) then drain(bytes, context)
    else writeStaged(intake, staged, bytes, context)

  private def drain(bytes: Source[ByteString, Any], context: RequestContext): Route =
    val ignored = bytes.runWith(Sink.ignore)(using context.materializer)
    onComplete(ignored): finished =>
      complete(drained(finished))

  private def drained(finished: Try[?]): HttpResponse =
    finished match
      case Failure(failure) if isTooLarge(failure) => tooLarge
      case Failure(failure) => throw failure
      case Success(_) => unsupported

  private def writeStaged(
    intake: Intake,
    staged: NamedUpload,
    bytes: Source[ByteString, Any],
    context: RequestContext,
  ): Route =
    val written = blobs.writeStaged(staged.fileId, bytes)(using context.materializer)
    // Size check, content sniffing, and the database insert all block; they run on the database pool.
    onComplete(written): finished =>
      api.completeOnDatabase(writtenFile(intake, staged, finished))

  private def writtenFile(intake: Intake, staged: NamedUpload, finished: Try[Any]): HttpResponse =
    finished match
      case Failure(failure) => writeFailed(staged.fileId, failure)
      case Success(io: IOResult) => afterWrite(intake, staged, io)
      case Success(other) => throw IllegalStateException("File write returned " + other.getClass.getName)

  private def writeFailed(fileId: FileId, failure: Throwable): HttpResponse =
    blobs.discard(fileId)
    if isTooLarge(failure) then tooLarge else throw failure

  private def afterWrite(intake: Intake, staged: NamedUpload, io: IOResult): HttpResponse =
    if io.wasSuccessful then sized(intake, staged) else failedIo(staged.fileId, io)

  private def failedIo(fileId: FileId, io: IOResult): HttpResponse =
    blobs.discard(fileId)
    io.status match
      case Failure(failure) if isTooLarge(failure) => tooLarge
      case Failure(failure) => throw failure
      case Success(_) => throw IllegalStateException("File write failed without an error.")

  private def sized(intake: Intake, staged: NamedUpload): HttpResponse =
    val size = blobs.stagedSize(staged.fileId)
    if size > FileLimits.MaxFileBytes then refuseLarge(staged.fileId)
    else if !uploadBudget.take(intake.accountId.text, size, System.currentTimeMillis()) then
      refuseLimited(staged.fileId)
    else sniffed(intake, staged, size)

  private def refuseLimited(fileId: FileId): HttpResponse =
    blobs.discard(fileId)
    RateLimits.limited

  private def sniffed(intake: Intake, staged: NamedUpload, size: Long): HttpResponse =
    FileSniff.mediaType(blobs.prefix(staged.fileId)) match
      case Left(refusal) => refuseSniff(staged.fileId, refusal)
      case Right(mediaType) => persist(intake, staged, mediaType, size)

  private def refuseSniff(fileId: FileId, refusal: FileRefusal): HttpResponse =
    blobs.discard(fileId)
    refusalResponse(refusal)

  private def refuseLarge(fileId: FileId): HttpResponse =
    blobs.discard(fileId)
    tooLarge

  private def persist(intake: Intake, staged: NamedUpload, mediaType: String, size: Long): HttpResponse =
    val draft = FileDraft(targetOf(intake, staged.fileId), staged.originalName, mediaType, size)
    files.save(draft) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(stored) => storedResponse(intake, stored)

  private def storedResponse(intake: Intake, stored: StoredFile): HttpResponse =
    onStored(sharedFile(intake, stored))
    ok(uploadJson(stored))

  private def sharedFile(intake: Intake, stored: StoredFile): SharedFile =
    SharedFile(
      RoomId(intake.roomId.toString),
      stored.messageId,
      stored.id.text,
      stored.originalName,
      stored.mediaType,
      stored.byteSize,
    )

  private def targetOf(intake: Intake, fileId: FileId): UploadTarget =
    UploadTarget(fileId, RoomId(intake.roomId.toString), MessageId(intake.messageId.toString), intake.accountId)

  // The sandbox CSP stops a downloaded file from running script or loading anything
  // even if a browser is talked into rendering it as a document. A storage redirect
  // cannot set it: the object response does not accept that override.
  private def fileResponse(stored: StoredFile, entity: ResponseEntity): HttpResponse =
    HttpResponse(
      StatusCodes.OK,
      scala.collection.immutable.Seq(disposition(stored), Nosniff, SandboxPolicy),
      entity,
    )

  private def disposition(stored: StoredFile): RawHeader =
    RawHeader("Content-Disposition", dispositionValue(stored))

  private def dispositionValue(stored: StoredFile): String =
    ContentDisposition.value(DownloadHeaders.kind(stored.mediaType), stored.originalName)

  private def sizeExceptions: ExceptionHandler =
    ExceptionHandler:
      case _: EntityStreamSizeException => complete(tooLarge)

  private def isTooLarge(failure: Throwable): Boolean =
    failure match
      case _: EntityStreamSizeException => true
      case other =>
        other.getCause match
          case _: EntityStreamSizeException => true
          case _ => false

  private def refusalResponse(refusal: FileRefusal): HttpResponse =
    refusal match
      case FileRefusal.Denied => denied
      case FileRefusal.TooLarge => tooLarge
      case FileRefusal.Unsupported => unsupported
      case FileRefusal.TooMany => ApiError.response(StatusCodes.Conflict, "conflict", FileRefusal.TooManyMessage)

  private def ok(body: UploadJson): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, write(body)))

  private def uploadJson(stored: StoredFile): UploadJson =
    UploadJson(stored.id.text, stored.originalName, stored.mediaType, stored.byteSize)

  private def denied: HttpResponse =
    ApiError.response(StatusCodes.Forbidden, "denied", FileRefusal.DeniedMessage)

  private def tooLarge: HttpResponse =
    ApiError.response(StatusCodes.ContentTooLarge, "too_large", FileRefusal.TooLargeMessage)

  private def unsupported: HttpResponse =
    ApiError.response(StatusCodes.UnsupportedMediaType, "unsupported_type", FileRefusal.UnsupportedMessage)

  private def newId(): FileId =
    FileId(UUID.randomUUID().toString)

  private val FieldName: String = "file"
  // The 20 s default would fail a 25 MB upload on links slower than about 10 Mbit/s.
  // Five minutes carries the largest file at about 0.7 Mbit/s.
  private val UploadTimeout: FiniteDuration = 5.minutes
  private val ChunkBytes: Int = 8192
  private val Nosniff: RawHeader = RawHeader("X-Content-Type-Options", "nosniff")
  private val SandboxPolicy: RawHeader = RawHeader("Content-Security-Policy", "sandbox; default-src 'none'")

  private final case class Intake(accountId: AccountId, roomId: UUID, messageId: UUID)
  private final case class NamedUpload(fileId: FileId, originalName: String)
  private final case class ReadyFile(stored: StoredFile, signedUrl: Option[String])
  private final case class UploadJson(id: String, originalName: String, mediaType: String, byteSize: Long)
      derives ReadWriter
