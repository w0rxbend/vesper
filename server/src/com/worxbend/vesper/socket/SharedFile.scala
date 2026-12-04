package com.worxbend.vesper.socket

import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId

final case class SharedFile(
  roomId: RoomId,
  messageId: MessageId,
  fileId: String,
  originalName: String,
  mediaType: String,
  byteSize: Long,
)
