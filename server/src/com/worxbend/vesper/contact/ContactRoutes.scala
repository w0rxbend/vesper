package com.worxbend.vesper.contact

import java.time.Instant
import java.util.UUID
import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.delete
import org.apache.pekko.http.scaladsl.server.Directives.entity
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathEnd
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.Route
import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.Account
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.http.ApiSupport
import com.worxbend.vesper.presence.Presence
import com.worxbend.vesper.presence.ShownStatus
import upickle.default.ReadWriter
import upickle.default.write

/**
 * Contact requests, contacts and bookmarks. Presence and status text are shown
 * for contacts only; an account bookmark on a non-contact shows it offline.
 */
final class ContactRoutes(api: ApiSupport, contacts: Contacts, bookmarks: Bookmarks, presence: Presence):
  def route: Route =
    pathPrefix("api"):
      concat(requestRoutes, contactRoute, bookmarkRoutes)

  private def requestRoutes: Route =
    pathPrefix("contact-requests"):
      concat(
        listRequests,
        postRequest,
        requestAction("accept", accepted),
        requestAction("decline", declined),
      )

  private def listRequests: Route =
    pathEnd:
      get:
        api.withSession: account =>
          api.completeOnDatabase(requestList(account.id))

  private def postRequest: Route =
    pathEnd:
      post:
        api.withSession: account =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(requested(account.id, rawJson))

  private def requestAction(action: String, answer: (AccountId, String) => HttpResponse): Route =
    pathPrefix(PathMatchers.JavaUUID): requestId =>
      path(action):
        post:
          api.withSession: account =>
            api.jsonBody: _ =>
              api.completeOnDatabase(answer(account.id, requestId.toString))

  private def contactRoute: Route =
    pathPrefix("contacts"):
      concat(listContacts, deleteContact)

  private def listContacts: Route =
    pathEnd:
      get:
        api.withSession: account =>
          api.completeOnDatabase(contactList(account.id))

  private def deleteContact: Route =
    path(PathMatchers.JavaUUID): otherId =>
      delete:
        api.withSession: account =>
          api.completeOnDatabase(removedContact(account.id, AccountId(otherId.toString)))

  private def bookmarkRoutes: Route =
    pathPrefix("bookmarks"):
      concat(listBookmarks, postBookmark, deleteBookmark)

  private def listBookmarks: Route =
    pathEnd:
      get:
        api.withSession: account =>
          api.completeOnDatabase(bookmarkList(account.id))

  private def postBookmark: Route =
    pathEnd:
      post:
        api.withSession: account =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(added(account.id, rawJson))

  private def deleteBookmark: Route =
    path(PathMatchers.JavaUUID): bookmarkId =>
      delete:
        api.withSession: account =>
          api.completeOnDatabase(removedBookmark(account.id, bookmarkId.toString))

  private def contactList(accountId: AccountId): HttpResponse =
    ok(ujson.Arr.from(contacts.cards(accountId).map(contactNode)).render())

  private def requestList(accountId: AccountId): HttpResponse =
    ok(write(contacts.requests(accountId).map(listedRequestJson)))

  private def bookmarkList(ownerId: AccountId): HttpResponse =
    ok(ujson.write(bookmarkValues(bookmarks.listed(ownerId))))

  private def contactNode(person: ContactCard): ujson.Obj =
    val node = personNode(person.card)
    node("presence") = ShownStatus.text(presence.shownStatus(person.card.id, person.setting))
    node("statusText") = person.statusText
    node

  private def personNode(card: AccountCard): ujson.Obj =
    ujson.Obj(
      "id" -> card.id.text,
      "handle" -> card.handle,
      "displayName" -> card.displayName,
      "avatarUrl" -> AccountCard.avatarJson(card),
    )

  private def listedRequestJson(row: ListedRequest): ListedRequestJson =
    ListedRequestJson(
      row.request.id,
      row.request.fromId.text,
      row.request.toId.text,
      statusText(row.request.status),
      row.handle,
      row.displayName,
    )

  private def bookmarkValues(rows: Vector[ListedBookmark]): ujson.Arr =
    ujson.Arr(rows.map(bookmarkValue)*)

  private def bookmarkValue(row: ListedBookmark): ujson.Obj =
    row match
      case pin: ListedBookmark.OnAccount => accountPin(pin)
      case ListedBookmark.OnRoom(id, roomId, name) => roomPin(id, roomId, name)

  private def accountPin(pin: ListedBookmark.OnAccount): ujson.Obj =
    val card = pin.person.card
    val shown = if pin.isContact then presence.shownStatus(card.id, pin.person.setting) else ShownStatus.Offline
    ujson.Obj(
      "id" -> pin.id,
      "accountId" -> card.id.text,
      "handle" -> card.handle,
      "displayName" -> card.displayName,
      "avatarUrl" -> AccountCard.avatarJson(card),
      "presence" -> ShownStatus.text(shown),
      "statusText" -> (if pin.isContact then ujson.Str(pin.person.statusText) else ujson.Null),
      "isContact" -> pin.isContact,
      "directRoomId" -> pin.directRoomId.fold[ujson.Value](ujson.Null)(ujson.Str(_)),
    )

  private def roomPin(id: String, roomId: String, name: Option[String]): ujson.Obj =
    name match
      case None => ujson.Obj("id" -> id, "roomId" -> roomId)
      case Some(text) => ujson.Obj("id" -> id, "roomId" -> roomId, "name" -> text)

  private def requested(fromId: AccountId, rawJson: String): HttpResponse =
    readTarget(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(toId) => requestResponse(contacts.request(fromId, toId, newId(), nowMillis()))

  private def accepted(accountId: AccountId, requestId: String): HttpResponse =
    contacts.accept(accountId, requestId) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(request) => ok(acceptedBody(request))

  private def declined(accountId: AccountId, requestId: String): HttpResponse =
    contacts.decline(accountId, requestId) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(request) => ok(requestBody(request))

  private def removedContact(accountId: AccountId, otherId: AccountId): HttpResponse =
    contacts.remove(accountId, otherId) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(_) => noContent

  private def added(ownerId: AccountId, rawJson: String): HttpResponse =
    readBookmark(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(draft) => bookmarkResponse(save(ownerId, draft))

  private def save(ownerId: AccountId, draft: BookmarkDraft): Either[ContactRefusal, Bookmark] =
    draft match
      case BookmarkDraft.OnAccount(accountId) => bookmarks.addAccount(ownerId, accountId, newId())
      case BookmarkDraft.OnRoom(roomId) => bookmarks.addRoom(ownerId, roomId, newId())

  private def removedBookmark(ownerId: AccountId, bookmarkId: String): HttpResponse =
    bookmarks.remove(ownerId, bookmarkId) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(_) => noContent

  private def readTarget(rawJson: String): Either[ContactRefusal, AccountId] =
    JsonBody.fields(rawJson).left.map(fromAccount).flatMap(targetField)

  private def targetField(obj: ujson.Obj): Either[ContactRefusal, AccountId] =
    JsonBody.text(obj, "accountId").left.map(fromAccount).flatMap(parsedAccountId)

  private def readBookmark(rawJson: String): Either[ContactRefusal, BookmarkDraft] =
    JsonBody.fields(rawJson).left.map(fromAccount).flatMap(bookmarkFields)

  private def bookmarkFields(obj: ujson.Obj): Either[ContactRefusal, BookmarkDraft] =
    (fieldText(obj, "accountId"), fieldText(obj, "roomId")) match
      case (Some(accountId), None) => accountDraft(accountId)
      case (None, Some(roomId)) => roomDraft(roomId)
      case _ => Left(ContactRefusal.Invalid(ContactRefusal.InvalidRequest))

  private def accountDraft(raw: String): Either[ContactRefusal, BookmarkDraft] =
    parsedAccountId(raw).map(BookmarkDraft.OnAccount.apply)

  private def roomDraft(raw: String): Either[ContactRefusal, BookmarkDraft] =
    parsedUuid(raw).map(BookmarkDraft.OnRoom.apply)

  private def parsedAccountId(raw: String): Either[ContactRefusal, AccountId] =
    parsedUuid(raw).map(AccountId.apply)

  private def parsedUuid(raw: String): Either[ContactRefusal, String] =
    try Right(UUID.fromString(raw).toString)
    catch case _: IllegalArgumentException => Left(ContactRefusal.Invalid(ContactRefusal.InvalidRequest))

  private def fieldText(obj: ujson.Obj, name: String): Option[String] =
    obj.value.get(name) match
      case None => None
      case Some(text: ujson.Str) => Some(text.str)
      case Some(_) => Some("")

  private def fromAccount(refusal: AccountRefusal): ContactRefusal =
    refusal match
      case AccountRefusal.Invalid(message) => ContactRefusal.Invalid(message)
      case AccountRefusal.Conflict(_) => unexpectedAccountRefusal()
      case AccountRefusal.Denied => unexpectedAccountRefusal()
      case AccountRefusal.Unauthenticated => unexpectedAccountRefusal()
      case AccountRefusal.Limited => unexpectedAccountRefusal()

  private def unexpectedAccountRefusal(): Nothing =
    throw IllegalStateException("Account refusal was not a JSON validation failure.")

  private def requestResponse(stored: Either[ContactRefusal, ContactRequest]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(request) => ok(requestBody(request))

  private def bookmarkResponse(stored: Either[ContactRefusal, Bookmark]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(bookmark) => ok(bookmarkBody(bookmark))

  private def refusalResponse(refusal: ContactRefusal): HttpResponse =
    refusal match
      case ContactRefusal.Invalid(message) =>
        ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case ContactRefusal.Conflict(message) =>
        ApiError.response(StatusCodes.Conflict, "conflict", message)
      case ContactRefusal.Denied =>
        ApiError.response(StatusCodes.Forbidden, "denied", ContactRefusal.DeniedMessage)
      case ContactRefusal.Limited =>
        ApiError.response(StatusCodes.TooManyRequests, "limited", ContactRefusal.LimitedMessage)

  private def ok(body: String): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, body))

  private def noContent: HttpResponse =
    HttpResponse(StatusCodes.NoContent)

  private def requestBody(request: ContactRequest): String =
    write(requestJson(request, statusText(request.status)))

  private def acceptedBody(request: ContactRequest): String =
    write(requestJson(request, "accepted"))

  private def requestJson(request: ContactRequest, status: String): ContactRequestJson =
    ContactRequestJson(request.id, request.fromId.text, request.toId.text, status)

  private def statusText(status: RequestStatus): String =
    status match
      case RequestStatus.Pending => "pending"
      case RequestStatus.Declined => "declined"

  private def bookmarkBody(bookmark: Bookmark): String =
    bookmark match
      case Bookmark.OnAccount(id, accountId) => write(AccountBookmarkJson(id, accountId.text))
      case Bookmark.OnRoom(id, roomId) => write(RoomBookmarkJson(id, roomId))

  private def newId(): String =
    UUID.randomUUID().toString

  private def nowMillis(): Long =
    Instant.now().toEpochMilli

  private enum BookmarkDraft:
    case OnAccount(accountId: AccountId)
    case OnRoom(roomId: String)

  private final case class ContactRequestJson(id: String, fromId: String, toId: String, status: String)
    derives ReadWriter
  private final case class AccountBookmarkJson(id: String, accountId: String) derives ReadWriter
  private final case class RoomBookmarkJson(id: String, roomId: String) derives ReadWriter
  private final case class ListedRequestJson(
    id: String,
    fromId: String,
    toId: String,
    status: String,
    handle: String,
    displayName: String,
  ) derives ReadWriter
