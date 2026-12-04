package com.worxbend.vesper.room

enum RoomRefusal:
  case Invalid(message: String)
  case Conflict(message: String)
  case Denied

object RoomRefusal:
  val InvalidRequest: String = "Request is invalid."
  val InvalidName: String = "Name is invalid."
  val SelfInvite: String = "Cannot invite yourself."
  val SelfRoom: String = "Cannot open a room with yourself."
  val UnknownAccount: String = "Account is invalid."
  val NotContact: String = "Not a contact."
  val AlreadyMember: String = "Already a member."
  val RoomFull: String = "Room is full."
  val DeniedMessage: String = "Not allowed."
