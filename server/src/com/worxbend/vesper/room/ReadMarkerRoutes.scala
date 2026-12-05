package com.worxbend.vesper.room

import java.util.UUID

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.message.MessageFields
import com.worxbend.vesper.message.MessageId

/** POST /api/rooms/{id}/read `{"messageId"}`: moves the caller's read marker forward. */
final class ReadMarkerRoutes(api: ApiSupport, markers: ReadMarkers, notices: RoomNotices):
  def route: Route =
    pathPrefix("api"):
      pathPrefix("rooms"):
        pathPrefix(PathMatchers.JavaUUID): roomId =>
          path("read"):
            post:
              api.withSession: account =>
                api.jsonBody: rawJson =>
                  api.completeOnDatabase(marked(account.id, roomId, rawJson))

  private def marked(accountId: AccountId, roomUuid: UUID, rawJson: String): HttpResponse =
    val roomId = RoomId(roomUuid.toString)
    readMessageId(rawJson).flatMap(messageId => moved(accountId, roomId, messageId)) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(_) => HttpResponse(StatusCodes.NoContent)

  // Every tab and device of the account hears about a marker that moved.
  private def moved(accountId: AccountId, roomId: RoomId, messageId: MessageId): Either[RoomRefusal, Unit] =
    markers.mark(accountId, roomId, messageId, System.currentTimeMillis()).map { isMoved =>
      if isMoved then notices.markedRead(accountId, roomId, messageId)
    }

  private def readMessageId(rawJson: String): Either[RoomRefusal, MessageId] =
    JsonBody
      .fields(rawJson)
      .flatMap(fields => JsonBody.text(fields, "messageId"))
      .left
      .map(_ => RoomRefusal.Invalid(RoomRefusal.InvalidRequest))
      .flatMap(raw => MessageFields.messageId(raw).left.map(_ => RoomRefusal.Invalid(RoomRefusal.InvalidRequest)))

  private def refusalResponse(refusal: RoomRefusal): HttpResponse =
    refusal match
      case RoomRefusal.Invalid(message) => ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case RoomRefusal.Conflict(message) => ApiError.response(StatusCodes.Conflict, "conflict", message)
      case RoomRefusal.Denied => ApiError.response(StatusCodes.Forbidden, "denied", RoomRefusal.DeniedMessage)
