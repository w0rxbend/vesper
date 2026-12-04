package com.worxbend.vesper.message

import java.util.UUID
import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.delete
import org.apache.pekko.http.scaladsl.server.Directives.entity
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathEnd
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.Route
import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.http.ApiSupport
import upickle.default.ReadWriter
import upickle.default.write

final class DeletionRoutes(api: ApiSupport, deletions: Deletions):
  def route: Route =
    pathPrefix("api"):
      concat(messageCommands, requestCommands)

  private def messageCommands: Route =
    pathPrefix("messages"):
      pathPrefix(PathMatchers.JavaUUID): messageId =>
        concat(deleteMessage(messageId), postRequest(messageId))

  private def deleteMessage(messageId: UUID): Route =
    pathEnd:
      delete:
        api.withSession: account =>
          api.completeOnDatabase(removed(account.id, messageId))

  private def postRequest(messageId: UUID): Route =
    path("deletion-request"):
      post:
        api.withSession: account =>
          api.jsonBody: _ =>
            api.completeOnDatabase(requested(account.id, messageId))

  private def requestCommands: Route =
    pathPrefix("deletion-requests"):
      pathPrefix(PathMatchers.JavaUUID): requestId =>
        concat(postAccept(requestId), postDecline(requestId), cancelRequest(requestId))

  private def postAccept(requestId: UUID): Route =
    path("accept"):
      post:
        api.withSession: account =>
          api.jsonBody: _ =>
            api.completeOnDatabase(accepted(account.id, requestId))

  private def postDecline(requestId: UUID): Route =
    path("decline"):
      post:
        api.withSession: account =>
          api.jsonBody: _ =>
            api.completeOnDatabase(declined(account.id, requestId))

  private def cancelRequest(requestId: UUID): Route =
    pathEnd:
      delete:
        api.withSession: account =>
          api.completeOnDatabase(cancelled(account.id, requestId))

  private def removed(accountId: AccountId, messageId: UUID): HttpResponse =
    cleared(deletions.remove(accountId, MessageId(messageId.toString)))

  private def requested(accountId: AccountId, messageId: UUID): HttpResponse =
    shown(deletions.request(accountId, MessageId(messageId.toString), newId()))

  private def accepted(accountId: AccountId, requestId: UUID): HttpResponse =
    shown(deletions.accept(accountId, requestId.toString))

  private def declined(accountId: AccountId, requestId: UUID): HttpResponse =
    shown(deletions.decline(accountId, requestId.toString))

  private def cancelled(accountId: AccountId, requestId: UUID): HttpResponse =
    cleared(deletions.cancel(accountId, requestId.toString))

  private def shown(stored: Either[MessageRefusal, DeletionRequest]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(request) => ok(requestBody(request))

  private def cleared(stored: Either[MessageRefusal, Unit]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(_) => noContent

  private def refusalResponse(refusal: MessageRefusal): HttpResponse =
    refusal match
      case MessageRefusal.Invalid(message) =>
        ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case MessageRefusal.Conflict(message) =>
        ApiError.response(StatusCodes.Conflict, "conflict", message)
      case MessageRefusal.Denied =>
        ApiError.response(StatusCodes.Forbidden, "denied", MessageRefusal.DeniedMessage)

  private def ok(body: String): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, body))

  private def noContent: HttpResponse =
    HttpResponse(StatusCodes.NoContent)

  private def requestBody(request: DeletionRequest): String =
    write(requestJson(request))

  private def requestJson(request: DeletionRequest): RequestJson =
    RequestJson(
      request.id,
      request.messageId.text,
      request.requesterId.text,
      DeletionStatus.text(request.status),
    )

  private def newId(): String =
    UUID.randomUUID().toString

  private final case class RequestJson(id: String, messageId: String, requesterId: String, status: String)
      derives ReadWriter
