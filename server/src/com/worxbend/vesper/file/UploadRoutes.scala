package com.worxbend.vesper.file

import java.util.UUID

import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.EntityStreamSizeException
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpRequest
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.model.headers.`Content-Length`
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.delete
import org.apache.pekko.http.scaladsl.server.Directives.extractRequestContext
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.handleExceptions
import org.apache.pekko.http.scaladsl.server.Directives.onComplete
import org.apache.pekko.http.scaladsl.server.Directives.onSuccess
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathEnd
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.Directives.put
import org.apache.pekko.http.scaladsl.server.Directives.withRequestTimeout
import org.apache.pekko.http.scaladsl.server.Directives.withSizeLimit
import org.apache.pekko.http.scaladsl.server.ExceptionHandler
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.RequestContext
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.Account
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.socket.SharedFile

import scala.concurrent.duration.DurationInt
import scala.concurrent.duration.FiniteDuration
import scala.util.Failure
import scala.util.Success

import upickle.default.ReadWriter
import upickle.default.write

/** Create, sign, list, complete, and abort one upload session. Part URLs are returned, never logged. */
final class UploadRoutes(
  api: ApiSupport,
  uploads: Uploads,
  targets: PartTargets,
  onStored: SharedFile => Unit,
):
  def route: Route =
    pathPrefix("api"):
      pathPrefix("uploads"):
        handleExceptions(sizeExceptions):
          concat(createRoute, sessionRoute)

  private def createRoute: Route =
    pathEnd:
      post:
        api.withSession: account =>
          api.jsonBody: raw =>
            api.completeOnDatabase(opened(account, raw))

  private def sessionRoute: Route =
    pathPrefix(PathMatchers.JavaUUID): uploadId =>
      api.withSession: account =>
        concat(ownerRoute(account, uploadId), partsRoute(account, uploadId))

  private def ownerRoute(account: Account, uploadId: UUID): Route =
    concat(sessionEnd(account, uploadId), finishRoute(account, uploadId))

  private def sessionEnd(account: Account, uploadId: UUID): Route =
    pathEnd:
      concat(get(listed(account, uploadId)), delete(removed(account, uploadId)))

  private def finishRoute(account: Account, uploadId: UUID): Route =
    path("complete"):
      post:
        api.jsonBody: raw =>
          api.completeOnDatabase(finished(account, uploadId, raw))

  private def partsRoute(account: Account, uploadId: UUID): Route =
    pathPrefix("parts"):
      concat(signRoute(account, uploadId), putRoute(account, uploadId))

  private def signRoute(account: Account, uploadId: UUID): Route =
    post:
      api.jsonBody: raw =>
        api.completeOnDatabase(signed(account, uploadId, raw))

  private def putRoute(account: Account, uploadId: UUID): Route =
    path(PathMatchers.IntNumber): number =>
      put:
        if targets.proxies then limitedProxy(account, uploadId, number) else rejectDirect

  private def limitedProxy(account: Account, uploadId: UUID, number: Int): Route =
    withRequestTimeout(PartTimeout):
      withSizeLimit(PartPlan.ProxyPartMaxBytes):
        proxyPart(account, uploadId, number)

  private def opened(account: Account, raw: String): HttpResponse =
    UploadRequest.create(raw) match
      case Left(refusal) => refused(refusal)
      case Right(request) => created(account, request)

  private def created(account: Account, request: UploadRequest.Create): HttpResponse =
    uploads.open(account.id, request, newId(), now()) match
      case Left(refusal) => refused(refusal)
      case Right(opened) => ok(OpenedJson(opened.id, opened.partSize, opened.partCount))

  private def listed(account: Account, uploadId: UUID): Route =
    api.completeOnDatabase(listResponse(account, uploadId))

  private def listResponse(account: Account, uploadId: UUID): HttpResponse =
    uploads.list(account.id, FileId(uploadId.toString), now()) match
      case Left(refusal) => refused(refusal)
      case Right(upload) => ok(listedJson(upload))

  private def removed(account: Account, uploadId: UUID): Route =
    api.completeOnDatabase(removeResponse(account, uploadId))

  private def removeResponse(account: Account, uploadId: UUID): HttpResponse =
    uploads.cancel(account.id, FileId(uploadId.toString), now()) match
      case Left(refusal) => refused(refusal)
      case Right(_) => HttpResponse(StatusCodes.NoContent)

  private def finished(account: Account, uploadId: UUID, raw: String): HttpResponse =
    UploadRequest.finish(raw) match
      case Left(refusal) => refused(refusal)
      case Right(finish) => attached(account, uploadId, finish.messageId)

  private def attached(account: Account, uploadId: UUID, messageId: MessageId): HttpResponse =
    uploads.finish(account.id, FileId(uploadId.toString), messageId, now()) match
      case Left(refusal) => refused(refusal)
      case Right(stored) => storedResponse(stored)

  private def signed(account: Account, uploadId: UUID, raw: String): HttpResponse =
    UploadRequest.numbers(raw) match
      case Left(refusal) => refused(refusal)
      case Right(numbers) => granted(account, uploadId, numbers)

  private def granted(account: Account, uploadId: UUID, numbers: Vector[Int]): HttpResponse =
    uploads.grant(account.id, FileId(uploadId.toString), numbers, now()) match
      case Left(refusal) => refused(refusal)
      case Right(grant) => ok(SignedJson(targets.urls(grant).map(targetJson)))

  private def proxyPart(account: Account, uploadId: UUID, number: Int): Route =
    extractRequestContext: context =>
      onSuccess(api.onDatabase(uploads.slot(account.id, FileId(uploadId.toString), number, now()))):
        case Left(refusal) => discard(context, refused(refusal))
        case Right(slot) => sizedPart(account, slot, context)

  private def sizedPart(account: Account, slot: PartSlot, context: RequestContext): Route =
    declaredLength(context.request) match
      case None => discard(context, lengthRequired)
      case Some(length) if length != slot.byteCount => discard(context, partSize)
      case Some(_) => streamPart(account, slot, context)

  private def streamPart(account: Account, slot: PartSlot, context: RequestContext): Route =
    val bytes = context.request.entity.dataBytes
    val written = targets.write(slot, bytes)(using context.materializer)
    onComplete(written):
      case Success(_) => api.completeOnDatabase(touched(account, slot))
      case Failure(failure) => complete(partFailed(failure))

  private def touched(account: Account, slot: PartSlot): HttpResponse =
    uploads.touch(account.id, FileId(slot.upload.key), now()) match
      case Left(refusal) => refused(refusal)
      case Right(_) => HttpResponse(StatusCodes.NoContent)

  private def rejectDirect: Route =
    extractRequestContext: context =>
      discard(context, directOnly)

  private def discard(context: RequestContext, response: HttpResponse): Route =
    val ignored = context.request.entity.discardBytes()(using context.materializer).future
    onComplete(ignored):
      case Failure(failure) if isTooLarge(failure) => complete(tooLarge(UploadRefusal.TooLargeMessage))
      case Failure(failure) => throw failure
      case Success(_) => complete(response)

  private def storedResponse(attached: AttachedUpload): HttpResponse =
    onStored(shared(attached))
    ok(storedJson(attached.stored))

  private def shared(attached: AttachedUpload): SharedFile =
    val stored = attached.stored
    SharedFile(
      attached.roomId,
      stored.messageId,
      stored.id.text,
      stored.originalName,
      stored.mediaType,
      stored.byteSize,
    )

  private def listedJson(upload: ListedUpload): ListedJson =
    ListedJson(upload.id, upload.byteSize, upload.partSize, upload.parts.map(partJson))

  private def partJson(part: StoredPart): PartJson =
    PartJson(part.number, part.byteCount, part.etag)

  private def targetJson(target: PartTarget): TargetJson =
    TargetJson(target.number, target.url)

  private def storedJson(stored: StoredFile): StoredJson =
    StoredJson(stored.id.text, stored.originalName, stored.mediaType, stored.byteSize)

  private def declaredLength(request: HttpRequest): Option[Long] =
    request.entity.contentLengthOption.orElse(request.header[`Content-Length`].map(_.length))

  private def partFailed(failure: Throwable): HttpResponse =
    if isTooLarge(failure) then tooLarge(UploadRefusal.TooLargeMessage)
    else if isShortPart(failure) then partSize
    else throw failure

  private def isShortPart(failure: Throwable): Boolean =
    failure match
      case mismatch: java.io.IOException =>
        Option(mismatch.getMessage).exists(_.startsWith(ShortPartPrefix))
      case _ => false

  private def isTooLarge(failure: Throwable): Boolean =
    failure match
      case _: EntityStreamSizeException => true
      case other =>
        other.getCause match
          case _: EntityStreamSizeException => true
          case _ => false

  private def refused(refusal: UploadRefusal): HttpResponse =
    refusal match
      case UploadRefusal.Denied => denied
      case UploadRefusal.Invalid => invalid(UploadRefusal.InvalidMessage)
      case UploadRefusal.TooLarge => tooLarge(UploadRefusal.TooLargeMessage)
      case UploadRefusal.PartLimit => tooLarge(UploadRefusal.PartLimitMessage)
      case UploadRefusal.Quota => quota
      case UploadRefusal.Limited => RateLimits.limited
      case UploadRefusal.Unsupported => unsupported
      case UploadRefusal.Incomplete => incomplete
      case UploadRefusal.TooMany => tooMany

  private def ok[A: ReadWriter](body: A): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, write(body)))

  private def sizeExceptions: ExceptionHandler =
    ExceptionHandler:
      case _: EntityStreamSizeException => complete(tooLarge(UploadRefusal.TooLargeMessage))

  private def now(): Long = System.currentTimeMillis()

  private def newId(): FileId = FileId(UUID.randomUUID().toString)

  private def denied: HttpResponse =
    ApiError.response(StatusCodes.Forbidden, "denied", FileRefusal.DeniedMessage)

  private def invalid(message: String): HttpResponse =
    ApiError.response(StatusCodes.BadRequest, "invalid", message)

  private def tooLarge(message: String): HttpResponse =
    ApiError.response(StatusCodes.ContentTooLarge, "too_large", message)

  private def quota: HttpResponse =
    ApiError.response(StatusCodes.ContentTooLarge, "quota", UploadRefusal.QuotaMessage)

  private def unsupported: HttpResponse =
    ApiError.response(StatusCodes.UnsupportedMediaType, "unsupported_type", FileRefusal.UnsupportedMessage)

  private def incomplete: HttpResponse =
    ApiError.response(StatusCodes.Conflict, "incomplete", UploadRefusal.IncompleteMessage)

  private def tooMany: HttpResponse =
    ApiError.response(StatusCodes.Conflict, "conflict", FileRefusal.TooManyMessage)

  private def directOnly: HttpResponse =
    invalid(UploadRefusal.DirectOnlyMessage)

  private def partSize: HttpResponse =
    invalid(UploadRefusal.PartSizeMessage)

  private def lengthRequired: HttpResponse =
    ApiError.response(StatusCodes.LengthRequired, "invalid", UploadRefusal.LengthMessage)

  private val PartTimeout: FiniteDuration = 15.minutes
  private val ShortPartPrefix: String = "Part was "

  private final case class OpenedJson(id: String, partSize: Long, partCount: Int) derives ReadWriter
  private final case class ListedJson(id: String, byteSize: Long, partSize: Long, parts: Vector[PartJson])
      derives ReadWriter
  private final case class PartJson(number: Int, byteSize: Long, etag: String) derives ReadWriter
  private final case class SignedJson(parts: Vector[TargetJson]) derives ReadWriter
  private final case class TargetJson(number: Int, url: String) derives ReadWriter
  private final case class StoredJson(id: String, originalName: String, mediaType: String, byteSize: Long)
      derives ReadWriter
