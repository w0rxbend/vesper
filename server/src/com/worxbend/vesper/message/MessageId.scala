package com.worxbend.vesper.message

opaque type MessageId = String

object MessageId:
  def apply(raw: String): MessageId = raw

  extension (id: MessageId)
    def text: String = id
