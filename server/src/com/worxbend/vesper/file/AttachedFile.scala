package com.worxbend.vesper.file

import com.worxbend.vesper.message.MessageId

final case class AttachedFile(
  messageId: MessageId,
  id: FileId,
  originalName: String,
  mediaType: String,
  byteSize: Long,
)
