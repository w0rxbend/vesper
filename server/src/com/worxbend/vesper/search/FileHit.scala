package com.worxbend.vesper.search

import com.worxbend.vesper.file.FileId
import com.worxbend.vesper.message.MessageId

/** A file whose name matched the same words as the message hit. */
final case class FileHit(messageId: MessageId, id: FileId, originalName: String, snippet: String)
