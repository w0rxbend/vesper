package com.worxbend.vesper.account

import java.time.Instant
import java.util.UUID
import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.model.headers.RawHeader
import org.apache.pekko.http.scaladsl.server.Directive1
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.delete
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.onSuccess
import org.apache.pekko.http.scaladsl.server.Directives.optionalCookie
import org.apache.pekko.http.scaladsl.server.Directives.patch
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.Directives.setCookie
import org.apache.pekko.http.scaladsl.server.Route
import com.worxbend.vesper.ApiError
import com.worxbend.vesper.http.ApiSupport
import upickle.default.ReadWriter
import upickle.default.write

final class AccountRoutes(
  accounts: Accounts,
  sessions: Sessions,
  api: ApiSupport,
  limiter: SignInLimiter,
  clientAddress: Directive1[String],
):
  def route: Route =
    pathPrefix("api"):
      concat(postAccounts, sessionRoute, accountRoute)

  private def postAccounts: Route =
    path("accounts"):
      post:
        clientAddress: remote =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(registered(remote, rawJson))

  private def sessionRoute: Route =
    path("session"):
      concat(postSession, deleteSession)

  private def postSession: Route =
    post:
      clientAddress: remote =>
        api.jsonBody: rawJson =>
          signedIn(remote, rawJson)

  private def deleteSession: Route =
    delete:
      optionalCookie(api.cookie.name): found =>
        found match
          case Some(pair) => completeSignOut(pair.value)
          case None => complete(unauthenticated)

  private def accountRoute: Route =
    path("account"):
      concat(readAccount, patchAccount)

  private def readAccount: Route =
    get:
      api.withSession: account =>
        complete(ok(accountBody(account)))

  private def patchAccount: Route =
    patch:
      api.withSession: account =>
        api.jsonBody: rawJson =>
          api.completeOnDatabase(renamed(account.id, rawJson))

  private def registered(remote: String, rawJson: String): HttpResponse =
    accounts.beginRegistration(remote, nowMillis()) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(_) =>
        readRegistration(rawJson) match
          case Left(refusal) => refusalResponse(refusal)
          case Right(registration) =>
            val accountId = AccountId(UUID.randomUUID().toString)
            toResponse(accounts.insert(registration, accountId))

  private def readRegistration(rawJson: String): Either[AccountRefusal, Registration] =
    JsonBody.fields(rawJson).flatMap { obj =>
      for
        email <- JsonBody.text(obj, "email")
        password <- JsonBody.text(obj, "password")
        handle <- JsonBody.text(obj, "handle")
        displayName <- JsonBody.text(obj, "displayName")
        validEmail <- AccountFields.email(email)
        validPassword <- AccountFields.password(password)
        validHandle <- AccountFields.handle(handle)
        validDisplayName <- AccountFields.displayName(displayName)
      yield new Registration(validEmail, validPassword, validHandle, validDisplayName)
    }

  private def signedIn(remote: String, rawJson: String): Route =
    onSuccess(api.onDatabase(authenticate(remote, rawJson))):
      case Left(AccountRefusal.Limited) => complete(signInLimited)
      case Left(refusal) => complete(refusalResponse(refusal))
      case Right(opened) =>
        setCookie(api.cookie.issued(opened.rawToken)):
          complete(ok(signedInBody(opened.account)))

  // The limit is checked before the password hash runs, and it applies to known and
  // unknown emails alike, so a refusal says nothing about whether an email exists.
  // Only a wrong password counts against the email key.
  private def authenticate(remote: String, rawJson: String): Either[AccountRefusal, OpenedSession] =
    readSignIn(rawJson).flatMap { fields =>
      if !limiter.tryAcquire(remote, fields.email, nowMillis()) then Left(AccountRefusal.Limited)
      else
        accounts.authenticate(fields.email, fields.password) match
          case Right(account) =>
            limiter.succeeded(fields.email)
            Right(new OpenedSession(account, sessions.open(account.id, nowMillis())))
          case Left(AccountRefusal.Denied) =>
            limiter.failed(fields.email, nowMillis())
            Left(AccountRefusal.Denied)
          case Left(refusal) => Left(refusal)
    }

  private def signInLimited: HttpResponse =
    ApiError.response(StatusCodes.TooManyRequests, "limited", AccountRefusal.SignInLimitedMessage)
      .withHeaders(RawHeader("Retry-After", (SignInLimiter.WindowMillis / 1000L).toString))

  private def readSignIn(rawJson: String): Either[AccountRefusal, SignInFields] =
    JsonBody.fields(rawJson).flatMap { obj =>
      for
        email <- JsonBody.text(obj, "email")
        password <- JsonBody.text(obj, "password")
      yield new SignInFields(email, password)
    }

  private def completeSignOut(rawToken: String): Route =
    onSuccess(api.onDatabase(sessions.close(rawToken))):
      case Left(refusal) => complete(refusalResponse(refusal))
      case Right(_) =>
        setCookie(api.cookie.expired):
          complete(HttpResponse(StatusCodes.NoContent))

  private def renamed(accountId: AccountId, rawJson: String): HttpResponse =
    readDisplayName(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(displayName) => toResponse(accounts.updateDisplayName(accountId, displayName))

  private def readDisplayName(rawJson: String): Either[AccountRefusal, String] =
    JsonBody.fields(rawJson).flatMap { obj =>
      JsonBody.text(obj, "displayName").flatMap(AccountFields.displayName)
    }

  private def toResponse(stored: Either[AccountRefusal, Account]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(account) => ok(accountBody(account))

  private def refusalResponse(refusal: AccountRefusal): HttpResponse =
    refusal match
      case AccountRefusal.Invalid(message) =>
        ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case AccountRefusal.Conflict(message) =>
        ApiError.response(StatusCodes.Conflict, "conflict", message)
      case AccountRefusal.Denied =>
        ApiError.response(StatusCodes.Unauthorized, "denied", AccountRefusal.DeniedMessage)
      case AccountRefusal.Unauthenticated =>
        ApiError.response(StatusCodes.Unauthorized, "unauthenticated", AccountRefusal.UnauthenticatedMessage)
      case AccountRefusal.Limited =>
        ApiError.response(StatusCodes.TooManyRequests, "limited", AccountRefusal.LimitedMessage)

  private def unauthenticated: HttpResponse =
    refusalResponse(AccountRefusal.Unauthenticated)

  private def ok(body: String): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, body))

  private def accountBody(account: Account): String =
    write(AccountJson(account.id.text, account.email, account.handle, account.displayName))

  private def signedInBody(account: Account): String =
    write(SignedInJson(account.id.text, account.handle, account.displayName))

  private def nowMillis(): Long =
    Instant.now().toEpochMilli()

  private final class SignInFields(val email: String, val password: String)
  private final class OpenedSession(val account: Account, val rawToken: String)
  private final case class AccountJson(id: String, email: String, handle: String, displayName: String)
    derives ReadWriter
  private final case class SignedInJson(id: String, handle: String, displayName: String) derives ReadWriter
