package com.worxbend.vesper.room

import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.message.MessageKind

/** JSON for GET /api/rooms. */
object RoomListJson:
  def render(summaries: Vector[RoomSummary]): String =
    ujson.Obj("rooms" -> ujson.Arr.from(summaries.map(node))).render()

  private def node(summary: RoomSummary): ujson.Obj =
    ujson.Obj(
      "id" -> summary.id.text,
      "name" -> summary.name,
      "kind" -> (if summary.direct then "direct" else "group"),
      "creatorId" -> summary.creatorId.text,
      "memberCount" -> summary.memberCount,
      "callMode" -> CallMode.text(summary.callMode),
      "lastMessage" -> summary.lastMessage.fold[ujson.Value](ujson.Null)(lastMessage),
      "peer" -> summary.peer.fold[ujson.Value](ujson.Null) { card =>
        ujson.Obj(
          "id" -> card.id.text,
          "handle" -> card.handle,
          "displayName" -> card.displayName,
          "avatarUrl" -> AccountCard.avatarJson(card),
        )
      },
      "unreadCount" -> summary.unreadCount,
      "lastReadMessageId" -> summary.lastReadMessageId.fold[ujson.Value](ujson.Null)(ujson.Str(_)),
    )

  private def lastMessage(last: LastMessage): ujson.Obj =
    ujson.Obj(
      "authorId" -> last.authorId.text,
      "body" -> last.body,
      "kind" -> MessageKind.text(last.kind),
      "createdAt" -> last.createdAt.toDouble,
    )
