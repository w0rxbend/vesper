package com.worxbend.vesper.socket

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.call.CallTicket
import com.worxbend.vesper.message.Message
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.message.MessageKind
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.Invite
import com.worxbend.vesper.room.IssuedInvite
import com.worxbend.vesper.room.RoomId

/** Server-to-client frames. Each is rendered once and the same string goes to every recipient. */
object SocketJson:
  def roster(roomId: RoomId, accountIds: Vector[AccountId], mode: CallMode): String =
    ujson.Obj(
      "type" -> "roster",
      "roomId" -> roomId.text,
      "accounts" -> ids(accountIds),
      "callMode" -> CallMode.text(mode),
    ).render()

  def posted(message: Message): String =
    ujson.Obj(
      "type" -> "message",
      "id" -> message.id.text,
      "roomId" -> message.roomId.text,
      "authorId" -> message.authorId.text,
      "body" -> message.body,
      "clientMessageId" -> message.clientMessageId.text,
      "kind" -> MessageKind.text(message.kind),
      "createdAt" -> message.createdAt.toDouble,
    ).render()

  def ring(roomId: RoomId, callId: String, mode: CallMode, authorId: AccountId): String =
    ujson.Obj(
      "type" -> "ring",
      "roomId" -> roomId.text,
      "callId" -> callId,
      "mode" -> CallMode.text(mode),
      "authorId" -> authorId.text,
    ).render()

  def call(roomId: RoomId, callId: String, mode: CallMode, participants: Vector[AccountId]): String =
    ujson.Obj(
      "type" -> "call",
      "roomId" -> roomId.text,
      "callId" -> callId,
      "mode" -> CallMode.text(mode),
      "participants" -> ids(participants),
    ).render()

  def callEnded(roomId: RoomId, callId: String): String =
    ujson.Obj("type" -> "callEnded", "roomId" -> roomId.text, "callId" -> callId).render()

  def file(shared: SharedFile): String =
    ujson.Obj(
      "type" -> "file",
      "roomId" -> shared.roomId.text,
      "messageId" -> shared.messageId.text,
      "id" -> shared.fileId,
      "originalName" -> shared.originalName,
      "mediaType" -> shared.mediaType,
      "byteSize" -> shared.byteSize.toDouble,
    ).render()

  def token(roomId: RoomId, ticket: CallTicket): String =
    ujson.Obj(
      "type" -> "token",
      "roomId" -> roomId.text,
      "url" -> ticket.url,
      "token" -> ticket.token,
      "mode" -> CallMode.text(ticket.mode),
    ).render()

  def read(roomId: RoomId, messageId: MessageId): String =
    ujson.Obj("type" -> "read", "roomId" -> roomId.text, "messageId" -> messageId.text).render()

  def messageDeleted(roomId: RoomId, messageId: MessageId): String =
    ujson.Obj("type" -> "messageDeleted", "roomId" -> roomId.text, "messageId" -> messageId.text).render()

  def invite(issued: IssuedInvite): String =
    ujson.Obj(
      "type" -> "invite",
      "inviteId" -> issued.invite.id,
      "roomId" -> issued.invite.roomId.text,
      "roomName" -> issued.roomName,
      "inviterId" -> issued.invite.fromId.text,
    ).render()

  def inviteDeclined(invite: Invite): String =
    ujson.Obj("type" -> "inviteDeclined", "inviteId" -> invite.id, "roomId" -> invite.roomId.text).render()

  def settings(version: Long): String =
    ujson.Obj("type" -> "settings", "version" -> version.toDouble).render()

  def presence(accountId: AccountId, status: String): String =
    ujson.Obj("type" -> "presence", "accountId" -> accountId.text, "status" -> status).render()

  val pong: String = ujson.Obj("type" -> "pong").render()

  def error(code: String, detail: String): String =
    ujson.Obj("type" -> "error", "error" -> code, "message" -> detail).render()

  /**
   * The last frame before the server closes the socket. `closeCode` is the
   * WebSocket close code the condition maps to (1008, 1009, 4401); Pekko HTTP
   * only sends 1000 on a server close, so clients read the reason from here.
   */
  def closing(code: String, detail: String, closeCode: Int): String =
    ujson.Obj("type" -> "error", "error" -> code, "message" -> detail, "closeCode" -> closeCode).render()

  private def ids(accountIds: Vector[AccountId]): ujson.Arr =
    ujson.Arr.from(accountIds.map(accountId => ujson.Str(accountId.text)))
