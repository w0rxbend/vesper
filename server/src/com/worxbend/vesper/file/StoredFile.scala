package com.worxbend.vesper.file

import com.worxbend.vesper.message.MessageId

final case class StoredFile(
  id: FileId,
  messageId: MessageId,
  originalName: String,
  mediaType: String,
  byteSize: Long,
)
