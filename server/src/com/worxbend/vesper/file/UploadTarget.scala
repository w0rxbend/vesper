package com.worxbend.vesper.file

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId

final case class UploadTarget(
  fileId: FileId,
  roomId: RoomId,
  messageId: MessageId,
  accountId: AccountId,
)
