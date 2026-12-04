package com.worxbend.vesper.contact

enum ContactRefusal:
  case Invalid(message: String)
  case Conflict(message: String)
  case Denied
  case Limited

object ContactRefusal:
  val InvalidRequest: String = "Request is invalid."
  val UnknownAccount: String = "Account is invalid."
  val SelfRequest: String = "Cannot request yourself."
  val SelfBookmark: String = "Cannot bookmark yourself."
  val AlreadyContacts: String = "Already contacts."
  val DeniedMessage: String = "Not allowed."
  val LimitedMessage: String = "Too many contact requests."
