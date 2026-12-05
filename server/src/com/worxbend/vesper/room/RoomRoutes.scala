package com.worxbend.vesper.room

import java.util.UUID
import org.apache.pekko.http.scaladsl.model.ContentTypes
import org.apache.pekko.http.scaladsl.model.HttpEntity
import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes
import org.apache.pekko.http.scaladsl.server.Directives.complete
import org.apache.pekko.http.scaladsl.server.Directives.concat
import org.apache.pekko.http.scaladsl.server.Directives.get
import org.apache.pekko.http.scaladsl.server.Directives.patch
import org.apache.pekko.http.scaladsl.server.Directives.path
import org.apache.pekko.http.scaladsl.server.Directives.pathEnd
import org.apache.pekko.http.scaladsl.server.Directives.pathPrefix
import org.apache.pekko.http.scaladsl.server.Directives.post
import org.apache.pekko.http.scaladsl.server.PathMatchers
import org.apache.pekko.http.scaladsl.server.Route
import com.worxbend.vesper.ApiError
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.http.ApiSupport
import upickle.default.ReadWriter
import upickle.default.write

final class RoomRoutes(
  api: ApiSupport,
  rooms: Rooms,
  participants: RoomId => Vector[AccountId],
  notices: RoomNotices,
):
  def route: Route =
    pathPrefix("api"):
      concat(postRoom, roomRoutes, inviteRoutes)

  private def postRoom: Route =
    path("rooms"):
      concat(
        get:
          api.withSession: account =>
            api.completeOnDatabase(ok(RoomListJson.render(rooms.summaries(account.id))))
        ,
        post:
          api.withSession: account =>
            api.jsonBody: rawJson =>
              api.completeOnDatabase(created(account.id, rawJson)),
      )

  private def roomRoutes: Route =
    pathPrefix("rooms"):
      concat(directRoute, roomById)

  private def roomById: Route =
    pathPrefix(PathMatchers.JavaUUID): roomId =>
      concat(readRoom(roomId), renameRoom(roomId), postInvite(roomId))

  private def directRoute: Route =
    path("direct"):
      post:
        api.withSession: account =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(opened(account.id, rawJson))

  private def readRoom(roomId: UUID): Route =
    pathEnd:
      get:
        api.withSession: account =>
          api.completeOnDatabase(shown(account.id, roomId))

  private def renameRoom(roomId: UUID): Route =
    pathEnd:
      patch:
        api.withSession: account =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(renamed(account.id, roomId, rawJson))

  private def postInvite(roomId: UUID): Route =
    path("invites"):
      post:
        api.withSession: account =>
          api.jsonBody: rawJson =>
            api.completeOnDatabase(invited(account.id, roomId, rawJson))

  private def inviteRoutes: Route =
    pathPrefix("invites"):
      concat(listInvites, inviteItem)

  private def listInvites: Route =
    pathEnd:
      get:
        api.withSession: account =>
          api.completeOnDatabase(inviteList(account.id))

  private def inviteItem: Route =
    pathPrefix(PathMatchers.JavaUUID): inviteId =>
      concat(
        invitePost(inviteId, "accept", accepted),
        invitePost(inviteId, "revoke", revoked),
        invitePost(inviteId, "decline", declined),
      )

  private def invitePost(
    inviteId: UUID,
    action: String,
    answer: (AccountId, UUID) => HttpResponse,
  ): Route =
    path(action):
      post:
        api.withSession: account =>
          api.jsonBody: _ =>
            api.completeOnDatabase(answer(account.id, inviteId))

  private def created(accountId: AccountId, rawJson: String): HttpResponse =
    readName(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(name) => ok(roomBody(rooms.createGroup(accountId, name, newRoomId())))

  private def shown(accountId: AccountId, roomId: UUID): HttpResponse =
    rooms.read(accountId, RoomId(roomId.toString)) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(room) => ok(roomWithCall(room))

  private def renamed(accountId: AccountId, roomId: UUID, rawJson: String): HttpResponse =
    readName(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(name) => toRoomResponse(rooms.rename(accountId, RoomId(roomId.toString), name))

  private def opened(accountId: AccountId, rawJson: String): HttpResponse =
    readAccount(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(otherId) => toRoomResponse(rooms.openDirect(accountId, otherId, newRoomId()))

  private def invited(accountId: AccountId, roomId: UUID, rawJson: String): HttpResponse =
    readAccount(rawJson) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(inviteeId) => inviteResponse(storeInvite(accountId, roomId, inviteeId))

  private def storeInvite(
    accountId: AccountId,
    roomId: UUID,
    inviteeId: AccountId,
  ): Either[RoomRefusal, Invite] =
    val issued = rooms.invite(accountId, RoomId(roomId.toString), inviteeId, newId())
    issued.foreach(notices.invited)
    issued.map(_.invite)

  private def accepted(accountId: AccountId, inviteId: UUID): HttpResponse =
    inviteResponse(rooms.accept(accountId, inviteId.toString))

  private def revoked(accountId: AccountId, inviteId: UUID): HttpResponse =
    inviteResponse(rooms.revoke(accountId, inviteId.toString))

  private def declined(accountId: AccountId, inviteId: UUID): HttpResponse =
    rooms.decline(accountId, inviteId.toString) match
      case Left(refusal) => refusalResponse(refusal)
      case Right(invite) =>
        notices.inviteDeclined(invite)
        HttpResponse(StatusCodes.NoContent)

  private def readName(rawJson: String): Either[RoomRefusal, String] =
    JsonBody.fields(rawJson).left.map(fromAccount).flatMap(nameField)

  private def nameField(obj: ujson.Obj): Either[RoomRefusal, String] =
    JsonBody.text(obj, "name").left.map(fromAccount).flatMap(RoomFields.name)

  private def readAccount(rawJson: String): Either[RoomRefusal, AccountId] =
    JsonBody.fields(rawJson).left.map(fromAccount).flatMap(accountField)

  private def accountField(obj: ujson.Obj): Either[RoomRefusal, AccountId] =
    JsonBody.text(obj, "accountId").left.map(fromAccount).flatMap(parsedAccountId)

  private def parsedAccountId(raw: String): Either[RoomRefusal, AccountId] =
    parsedUuid(raw).map(AccountId.apply)

  private def parsedUuid(raw: String): Either[RoomRefusal, String] =
    try Right(UUID.fromString(raw).toString)
    catch case _: IllegalArgumentException => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))

  private def fromAccount(refusal: AccountRefusal): RoomRefusal =
    refusal match
      case AccountRefusal.Invalid(message) => RoomRefusal.Invalid(message)
      case AccountRefusal.Conflict(_) => unexpectedAccountRefusal()
      case AccountRefusal.Denied => unexpectedAccountRefusal()
      case AccountRefusal.Unauthenticated => unexpectedAccountRefusal()
      case AccountRefusal.Limited => unexpectedAccountRefusal()

  private def unexpectedAccountRefusal(): Nothing =
    throw IllegalStateException("Account refusal was not a JSON validation failure.")

  private def toRoomResponse(stored: Either[RoomRefusal, RoomView]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(room) => ok(roomBody(room))

  private def inviteResponse(stored: Either[RoomRefusal, Invite]): HttpResponse =
    stored match
      case Left(refusal) => refusalResponse(refusal)
      case Right(invite) => ok(inviteBody(invite))

  private def refusalResponse(refusal: RoomRefusal): HttpResponse =
    refusal match
      case RoomRefusal.Invalid(message) =>
        ApiError.response(StatusCodes.BadRequest, "invalid", message)
      case RoomRefusal.Conflict(message) =>
        ApiError.response(StatusCodes.Conflict, "conflict", message)
      case RoomRefusal.Denied =>
        ApiError.response(StatusCodes.Forbidden, "denied", RoomRefusal.DeniedMessage)

  private def ok(body: String): HttpResponse =
    HttpResponse(StatusCodes.OK, entity = HttpEntity(ContentTypes.`application/json`, body))

  private def roomBody(room: RoomView): String =
    write(roomJson(room))

  // The call block lists who LiveKit reports in the call right now.
  private def roomWithCall(room: RoomView): String =
    val node = upickle.default.writeJs(roomJson(room)).obj
    node("call") = ujson.Obj(
      "mode" -> CallMode.text(room.callMode),
      "participants" -> ujson.Arr.from(participants(room.id).map(id => ujson.Str(id.text))),
    )
    ujson.Obj.from(node).render()

  private def roomJson(room: RoomView): RoomJson =
    RoomJson(
      room.id.text,
      room.name,
      room.creatorId.text,
      room.direct,
      CallMode.text(room.callMode),
      room.members.map(memberJson),
    )

  private def memberJson(member: AccountCard): MemberJson =
    MemberJson(member.id.text, member.handle, member.displayName, AccountCard.avatarUrl(member.id, member.avatarFileId))

  private def inviteBody(invite: Invite): String =
    write(inviteJson(invite))

  private def inviteList(accountId: AccountId): HttpResponse =
    ok(write(rooms.invitesFor(accountId).map(listedInviteJson)))

  private def listedInviteJson(row: ListedInvite): ListedInviteJson =
    ListedInviteJson(
      row.invite.id,
      row.invite.roomId.text,
      row.invite.fromId.text,
      row.invite.toId.text,
      InviteStatus.text(row.invite.status),
      row.handle,
      row.displayName,
      row.roomName,
      memberJson(row.inviter),
    )

  private def inviteJson(invite: Invite): InviteJson =
    InviteJson(
      invite.id,
      invite.roomId.text,
      invite.fromId.text,
      invite.toId.text,
      InviteStatus.text(invite.status),
    )

  private def newRoomId(): RoomId =
    RoomId(UUID.randomUUID().toString)

  private def newId(): String =
    UUID.randomUUID().toString

  private final case class MemberJson(id: String, handle: String, displayName: String, avatarUrl: Option[String])
      derives ReadWriter
  private final case class RoomJson(
    id: String,
    name: String,
    creatorId: String,
    direct: Boolean,
    callMode: String,
    members: Vector[MemberJson],
  ) derives ReadWriter
  private final case class InviteJson(
    id: String,
    roomId: String,
    fromId: String,
    toId: String,
    status: String,
  ) derives ReadWriter
  private final case class ListedInviteJson(
    id: String,
    roomId: String,
    fromId: String,
    toId: String,
    status: String,
    handle: String,
    displayName: String,
    roomName: String,
    inviter: MemberJson,
  ) derives ReadWriter
