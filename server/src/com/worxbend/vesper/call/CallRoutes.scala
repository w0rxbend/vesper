package com.worxbend.vesper.call

import java.util.UUID

import org.apache.pekko.actor.typed.ActorRef
import org.apache.pekko.event.LoggingAdapter
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.LiveKitCredentials
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId

import io.livekit.server.WebhookReceiver
import livekit.LivekitWebhook.WebhookEvent

/**
 * REST call endpoints and the LiveKit webhook.
 *
 * POST /api/rooms/{id}/call          {"mode":"voice"|"video"} -> start or join the running call
 * POST /api/rooms/{id}/call/token    -> a token for the running call, 409 when idle
 * POST /api/livekit/webhook          -> presence events signed by LiveKit
 */
final class CallRoutes(
  api: ApiSupport,
  calls: Calls,
  credentials: Option[LiveKitCredentials],
  presence: ActorRef[CallPresence.Command],
  log: LoggingAdapter,
):
  private val receiver: Option[WebhookReceiver] =
    credentials.map(keys => new WebhookReceiver(keys.apiKey, keys.apiSecret))

  def route: Route =
    pathPrefix("api"):
      concat(callRoutes, webhookRoute)

  private def callRoutes: Route =
    pathPrefix("rooms" / PathMatchers.JavaUUID / "call"): roomId =>
      concat(
        pathEnd:
          post:
            api.withSession: account =>
              api.jsonBody: raw =>
                readMode(raw) match
                  case None => complete(invalidMode)
                  case Some(mode) => api.completeOnDatabase(started(account.id, roomId, mode))
        ,
        path("token"):
          post:
            api.withSession: account =>
              api.jsonBody: _ =>
                api.completeOnDatabase(joined(account.id, roomId)),
      )

  private def webhookRoute: Route =
    path("livekit" / "webhook"):
      post:
        optionalHeaderValueByName("Authorization"): authorization =>
          withSizeLimit(ApiSupport.JsonBodyLimitBytes):
            // LiveKit sends application/webhook+json; the signature, not the content type, is the check.
            entity(as[String]): body =>
              complete(received(body, authorization))

  private def started(accountId: AccountId, roomId: UUID, mode: CallMode): HttpResponse =
    calls.start(accountId, RoomId(roomId.toString), mode) match
      case Left(refusal) => CallRefusal.response(refusal)
      case Right(CallStart.Opened(ticket)) => ApiSupport.ok(ticketJson(ticket, Some(true)))
      case Right(CallStart.Running(ticket)) => ApiSupport.ok(ticketJson(ticket, Some(false)))

  private def joined(accountId: AccountId, roomId: UUID): HttpResponse =
    calls.join(accountId, RoomId(roomId.toString)) match
      case Left(refusal) => CallRefusal.response(refusal)
      case Right(ticket) => ApiSupport.ok(ticketJson(ticket, None))

  private def received(body: String, authorization: Option[String]): HttpResponse =
    (receiver, authorization) match
      case (None, _) =>
        ApiError.response(StatusCodes.ServiceUnavailable, "unavailable", CallRefusal.UnavailableMessage)
      case (_, None) => unverified
      case (Some(verifier), Some(header)) =>
        verified(verifier, body, header) match
          case None => unverified
          case Some(event) =>
            WebhookEvents.presence(event) match
              case Some(presenceEvent) => presence ! CallPresence.Observed(presenceEvent)
              case None => log.debug("Ignored LiveKit webhook event {}.", event.getEvent)
            HttpResponse(StatusCodes.OK)

  // The receiver checks the JWT signature, the issuer key, and the body sha256.
  // Every way it can fail (bad signature, wrong key, tampered body, malformed JSON)
  // means the same thing at this trust boundary: do not believe the body.
  private def verified(verifier: WebhookReceiver, body: String, header: String): Option[WebhookEvent] =
    try Some(verifier.receive(body, header))
    catch
      case failure: Exception =>
        log.warning("Rejected a LiveKit webhook: {}", failure.getClass.getSimpleName)
        None

  private def readMode(raw: String): Option[CallMode] =
    JsonBody.fields(raw).toOption.flatMap(fields => JsonBody.text(fields, "mode").toOption) match
      case Some("voice") => Some(CallMode.Voice)
      case Some("video") => Some(CallMode.Video)
      case _ => None

  private def ticketJson(ticket: CallTicket, started: Option[Boolean]): String =
    val node = ujson.Obj("url" -> ticket.url, "token" -> ticket.token, "mode" -> CallMode.text(ticket.mode))
    started.foreach(flag => node("started") = flag)
    node.render()

  private val invalidMode: HttpResponse =
    ApiError.response(StatusCodes.BadRequest, "invalid", "mode must be \"voice\" or \"video\".")

  private val unverified: HttpResponse =
    ApiError.response(StatusCodes.Unauthorized, "unverified", "Webhook signature is missing or invalid.")
