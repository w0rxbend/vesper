package com.worxbend.vesper.room

object RoomFields:
  private val NameMin: Int = 1
  private val NameMax: Int = 60

  def name(raw: String): Either[RoomRefusal, String] =
    if raw.length >= NameMin && raw.length <= NameMax then Right(raw)
    else Left(RoomRefusal.Invalid(RoomRefusal.InvalidName))
