package com.worxbend.vesper.search

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId

/** One message the caller can read. `snippet` uses U+0002 and U+0003, never HTML. */
final case class SearchHit(
  messageId: MessageId,
  roomId: RoomId,
  roomName: String,
  authorId: AccountId,
  authorHandle: String,
  authorDisplayName: String,
  kind: String,
  createdAt: Long,
  snippet: String,
  files: Vector[FileHit],
)
