package com.worxbend.vesper.account

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.parameterMap
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.http.RateLimits
import com.worxbend.vesper.http.TokenBucket

/** GET /api/accounts?q=: account search, rate-limited per account. */
final class AccountSearchRoutes(api: ApiSupport, accountSearch: AccountSearch, searchBudget: TokenBucket):
  def route: Route =
    pathPrefix("api"):
      path("accounts"):
        get:
          api.withSession: account =>
            parameterMap: params =>
              if !searchBudget.tryTake(account.id.text, 1L, System.currentTimeMillis()) then
                complete(RateLimits.limited)
              else api.completeOnDatabase(searched(account.id, params.getOrElse("q", "")))

  private def searched(viewerId: AccountId, rawQuery: String): HttpResponse =
    val hits = accountSearch.search(viewerId, rawQuery).map { card =>
      ujson.Obj(
        "id" -> card.id.text,
        "handle" -> card.handle,
        "displayName" -> card.displayName,
        "avatarUrl" -> AccountCard.avatarJson(card),
      )
    }
    ApiSupport.ok(ujson.Arr.from(hits).render())
