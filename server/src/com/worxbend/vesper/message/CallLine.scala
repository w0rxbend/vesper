package com.worxbend.vesper.message

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.RoomId

final class CallLine(
  val messageId: MessageId,
  val roomId: RoomId,
  val authorId: AccountId,
  val clientMessageId: ClientMessageId,
)
