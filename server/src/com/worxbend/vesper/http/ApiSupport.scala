package com.worxbend.vesper.http

import java.time.Instant

import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.MediaTypes
import org.apache.pekko.http.scaladsl.model.RequestEntity
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.Account
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.account.SessionCookie
import com.worxbend.vesper.account.Sessions

import scala.concurrent.ExecutionContext
import scala.concurrent.Future

/**
 * Directives every API route shares: the session check, the JSON body rules, and
 * moving blocking database work onto the database dispatcher.
 *
 * Route code must never call a Store method directly on the routing thread.
 * Wrap the call in `onDatabase` and complete with the returned Future.
 */
final class ApiSupport(sessions: Sessions, val cookie: SessionCookie, val database: ExecutionContext):

  /** Runs blocking database work on the database dispatcher. */
  def onDatabase[A](work: => A): Future[A] =
    Future(work)(using database)

  /** Completes with a response built on the database dispatcher. */
  def completeOnDatabase(work: => HttpResponse): Route =
    complete(onDatabase(work))

  /** Resolves the session cookie to an account, or answers 401. */
  def withSession(inner: Account => Route): Route =
    optionalCookie(cookie.name):
      case None => complete(ApiSupport.unauthenticated)
      case Some(pair) =>
        onSuccess(onDatabase(sessions.account(pair.value, Instant.now().toEpochMilli))):
          case Right(account) => inner(account)
          case Left(_) => complete(ApiSupport.unauthenticated)

  /**
   * Reads a request body of at most 64 KiB. A non-empty body must be declared as
   * `application/json`; anything else is refused with 415 before it is parsed.
   * An empty body (action endpoints such as accept or decline) is passed as "".
   */
  def jsonBody(inner: String => Route): Route =
    withSizeLimit(ApiSupport.JsonBodyLimitBytes):
      extractRequestEntity: requestEntity =>
        jsonEntity(requestEntity, inner)

  // Refuse from Content-Length before the unmarshaller subscribes. Opening an
  // oversized entity fails the stream and can reset the socket before the 413.
  private def jsonEntity(requestEntity: RequestEntity, inner: String => Route): Route =
    if requestEntity.isKnownEmpty then inner("")
    else if requestEntity.contentType.mediaType != MediaTypes.`application/json` then
      complete(ApiSupport.notJson)
    else if declaredOverLimit(requestEntity) then complete(ApiSupport.tooLarge)
    else readJson(inner)

  private def declaredOverLimit(requestEntity: RequestEntity): Boolean =
    requestEntity.contentLengthOption.exists(_ > ApiSupport.JsonBodyLimitBytes)

  private def readJson(inner: String => Route): Route =
    entity(as[String]): raw =>
      if raw.isEmpty then inner("") else inner(raw)

object ApiSupport:
  val JsonBodyLimitBytes: Long = 64L * 1024L

  val unauthenticated: HttpResponse =
    ApiError.response(StatusCodes.Unauthorized, "unauthenticated", AccountRefusal.UnauthenticatedMessage)

  val notJson: HttpResponse =
    ApiError.response(StatusCodes.UnsupportedMediaType, "unsupported_type", "Request body must be application/json.")

  val tooLarge: HttpResponse =
    ApiError.response(StatusCodes.ContentTooLarge, "too_large", "Request body is too large.")

  def ok(body: String): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, body))
