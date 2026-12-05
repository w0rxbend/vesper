package com.worxbend.vesper.profile

import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.put
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.TokenBucket

/**
 * GET and PUT /api/account/settings. PUT carries the version the client last read;
 * a stale one answers 409 with the current version and document, so the client
 * can merge and retry.
 */
final class SettingsRoutes(api: ApiSupport, settings: Settings, writeBudget: TokenBucket, notices: ProfileNotices):
  def route: Route =
    pathPrefix("api"):
      pathPrefix("account"):
        path("settings"):
          concat(readSettings, putSettings)

  private def readSettings: Route =
    get:
      api.withSession: account =>
        api.completeOnDatabase(ApiSupport.ok(SettingsRoutes.body(settings.read(account.id)).render()))

  private def putSettings: Route =
    put:
      api.withSession: account =>
        api.jsonBody: rawJson =>
          if !writeBudget.tryTake(account.id.text, 1L, System.currentTimeMillis()) then complete(RateLimits.limited)
          else api.completeOnDatabase(written(account.id, rawJson))

  private def written(accountId: AccountId, rawJson: String): HttpResponse =
    readWrite(rawJson) match
      case Left(message) => ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case Right(request) =>
        settings.write(accountId, request.version, request.document) match
          case Left(current) => conflict(current)
          case Right(stored) =>
            notices.settingsChanged(accountId, stored.version)
            notices.presenceInputsChanged(accountId)
            ApiSupport.ok(SettingsRoutes.body(stored).render())

  private def readWrite(rawJson: String): Either[String, WriteRequest] =
    for
      fields <- JsonBody.fields(rawJson).left.map(_ => "Request is invalid.")
      version <- versionField(fields)
      raw <- fields.value.get("settings").toRight("settings is required.")
      document <- SettingsDocument.normalize(raw)
    yield WriteRequest(version, document)

  private def versionField(fields: ujson.Obj): Either[String, Long] =
    fields.value.get("version") match
      case Some(ujson.Num(number)) if number >= 0 && number <= MaxVersion && number == number.floor =>
        Right(number.toLong)
      case _ => Left("version must be a whole number of at least 0.")

  private def conflict(current: StoredSettings): HttpResponse =
    val body = SettingsRoutes.body(current)
    body("error") = "conflict"
    body("message") = "Settings changed elsewhere. Merge with these and retry."
    HttpResponse(StatusCodes.Conflict, entity = HttpEntity(ContentTypes.`application/json`, body.render()))

  // Above 2^53 a JSON number no longer holds every whole value exactly.
  private val MaxVersion: Double = 9007199254740991.0

  private final case class WriteRequest(version: Long, document: ujson.Obj)

object SettingsRoutes:
  def body(stored: StoredSettings): ujson.Obj =
    ujson.Obj("version" -> stored.version.toDouble, "settings" -> stored.document)
