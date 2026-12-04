package com.worxbend.vesper.message

enum MessageRefusal:
  case Invalid(message: String)
  case Conflict(message: String)
  case Denied

object MessageRefusal:
  val InvalidRequest: String = "Request is invalid."
  val InvalidBody: String = "Body is invalid."
  val ReusedId: String = "Message id was reused with a different body."
  val OpenDeletion: String = "A deletion request is already open."
  val DeniedMessage: String = "Not allowed."
