package com.worxbend.vesper.message

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.RoomId

/** One log line. `createdAt` is milliseconds since the epoch, set by the server on insert. */
final case class Message(
  id: MessageId,
  roomId: RoomId,
  authorId: AccountId,
  body: String,
  clientMessageId: ClientMessageId,
  kind: MessageKind,
  createdAt: Long,
)
