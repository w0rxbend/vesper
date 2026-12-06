package com.worxbend.vesper.search

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.parameterMap
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.TokenBucket

/** GET /api/search?q=: messages and file names in the caller's rooms. */
final class SearchRoutes(api: ApiSupport, search: Search, searchBudget: TokenBucket):
  def route: Route =
    pathPrefix("api"):
      path("search"):
        get:
          api.withSession: account =>
            parameterMap: params =>
              api.completeOnDatabase(answered(account.id, params))

  private def answered(accountId: AccountId, params: Map[String, String]): HttpResponse =
    SearchRequest.parse(params) match
      case Left(refusal) => refused(refusal)
      case Right(request) => limited(accountId, request)

  private def limited(accountId: AccountId, request: SearchRequest): HttpResponse =
    if !searchBudget.tryTake(accountId.text, 1L, System.currentTimeMillis()) then RateLimits.limited
    else toResponse(search.search(accountId, request))

  private def toResponse(outcome: Either[SearchRefusal, SearchPage]): HttpResponse =
    outcome match
      case Left(refusal) => refused(refusal)
      case Right(page) => ApiSupport.ok(pageJson(page).render())

  private def refused(refusal: SearchRefusal): HttpResponse =
    refusal match
      case SearchRefusal.Invalid(message) =>
        ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case SearchRefusal.Denied =>
        ApiError.response(StatusCodes.Forbidden, "denied", SearchRefusal.DeniedMessage)
      case SearchRefusal.TimedOut =>
        ApiError.response(StatusCodes.ServiceUnavailable, "timeout", SearchRefusal.TimeoutMessage)

  private def pageJson(page: SearchPage): ujson.Obj =
    ujson.Obj("hits" -> ujson.Arr.from(page.hits.map(hitJson)), "hasMore" -> page.hasMore)

  private def hitJson(hit: SearchHit): ujson.Obj =
    ujson.Obj(
      "id" -> hit.messageId.text,
      "room" -> roomJson(hit),
      "author" -> authorJson(hit),
      "createdAt" -> hit.createdAt.toDouble,
      "kind" -> hit.kind,
      "snippet" -> hit.snippet,
      "files" -> ujson.Arr.from(hit.files.map(fileJson)),
    )

  private def roomJson(hit: SearchHit): ujson.Obj =
    ujson.Obj("id" -> hit.roomId.text, "name" -> hit.roomName)

  private def authorJson(hit: SearchHit): ujson.Obj =
    ujson.Obj("id" -> hit.authorId.text, "handle" -> hit.authorHandle, "displayName" -> hit.authorDisplayName)

  private def fileJson(file: FileHit): ujson.Obj =
    ujson.Obj("id" -> file.id.text, "originalName" -> file.originalName, "snippet" -> file.snippet)
