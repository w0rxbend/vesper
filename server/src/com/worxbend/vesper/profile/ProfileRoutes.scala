package com.worxbend.vesper.profile

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.patch
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Route

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountFields
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.account.AccountStatus
import com.worxbend.vesper.account.AccountView
import com.worxbend.vesper.account.Accounts
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.account.ProfileEdit
import com.worxbend.vesper.http.ApiSupport

/** GET and PATCH /api/account: the signed-in account with its profile. */
final class ProfileRoutes(api: ApiSupport, accounts: Accounts, notices: ProfileNotices):
  def route: Route =
    pathPrefix("api"):
      path("account"):
        concat(readAccount, patchAccount)

  private def readAccount: Route =
    get:
      api.withSession: account =>
        api.completeOnDatabase(shown(account.id))

  private def patchAccount: Route =
    patch:
      api.withSession: account =>
        api.jsonBody: rawJson =>
          api.completeOnDatabase(edited(account.id, rawJson))

  private def shown(accountId: AccountId): HttpResponse =
    accounts.view(accountId) match
      case Some(view) => ApiSupport.ok(ProfileRoutes.body(view).render())
      case None => ApiSupport.unauthenticated

  private def edited(accountId: AccountId, rawJson: String): HttpResponse =
    readEdit(rawJson).flatMap(edit => accounts.updateProfile(accountId, edit).map(view => (edit, view))) match
      case Left(refusal) => refusalResponse(refusal)
      case Right((edit, view)) =>
        if edit.status.isDefined then notices.presenceInputsChanged(accountId)
        ApiSupport.ok(ProfileRoutes.body(view).render())

  private def readEdit(rawJson: String): Either[AccountRefusal, ProfileEdit] =
    JsonBody.fields(rawJson).flatMap { fields =>
      for
        displayName <- optional(fields, "displayName", AccountFields.displayName)
        statusText <- optional(fields, "statusText", AccountFields.statusText)
        status <- optional(fields, "status", AccountFields.status)
        accent <- optional(fields, "accent", AccountFields.accent)
        edit <- nonEmpty(ProfileEdit(displayName, statusText, status, accent))
      yield edit
    }

  // An absent field stays as stored; a present field must be a valid string.
  private def optional[A](
    fields: ujson.Obj,
    name: String,
    check: String => Either[AccountRefusal, A],
  ): Either[AccountRefusal, Option[A]] =
    fields.value.get(name) match
      case None => Right(None)
      case Some(ujson.Str(text)) => check(text).map(Some(_))
      case Some(_) => Left(AccountRefusal.Invalid(s"$name must be a string."))

  private def nonEmpty(edit: ProfileEdit): Either[AccountRefusal, ProfileEdit] =
    val touched = edit.displayName.nonEmpty || edit.statusText.nonEmpty || edit.status.nonEmpty || edit.accent.nonEmpty
    if touched then Right(edit) else Left(AccountRefusal.Invalid("No profile field to change."))

  private def refusalResponse(refusal: AccountRefusal): HttpResponse =
    refusal match
      case AccountRefusal.Invalid(message) => ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case AccountRefusal.Unauthenticated => ApiSupport.unauthenticated
      case AccountRefusal.Conflict(_) => unexpectedRefusal()
      case AccountRefusal.Denied => unexpectedRefusal()
      case AccountRefusal.Limited => unexpectedRefusal()

  private def unexpectedRefusal(): Nothing =
    throw IllegalStateException("A profile edit can only be invalid or unauthenticated.")

object ProfileRoutes:
  /** The owner's view of the account, as GET and PATCH /api/account answer it. */
  def body(view: AccountView): ujson.Obj =
    ujson.Obj(
      "id" -> view.account.id.text,
      "email" -> view.account.email,
      "handle" -> view.account.handle,
      "displayName" -> view.account.displayName,
      "status" -> AccountStatus.text(view.profile.status),
      "statusText" -> view.profile.statusText,
      "accent" -> view.profile.accent,
      "avatarUrl" -> AccountCard.avatarUrl(view.account.id, view.profile.avatarFileId).fold[ujson.Value](ujson.Null)(
        ujson.Str(_),
      ),
    )
