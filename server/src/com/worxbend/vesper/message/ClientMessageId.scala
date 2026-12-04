package com.worxbend.vesper.message

opaque type ClientMessageId = String

object ClientMessageId:
  def apply(raw: String): ClientMessageId = raw

  extension (id: ClientMessageId)
    def text: String = id
