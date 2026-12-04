package com.worxbend.vesper.room

opaque type RoomId = String

object RoomId:
  def apply(raw: String): RoomId = raw

  extension (id: RoomId)
    def text: String = id
