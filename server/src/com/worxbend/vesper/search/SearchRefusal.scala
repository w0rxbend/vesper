package com.worxbend.vesper.search

enum SearchRefusal:
  case Invalid(message: String)
  case Denied
  case TimedOut

object SearchRefusal:
  val InvalidQuery: String = "Query is invalid."
  val InvalidRequest: String = "Request is invalid."
  val DeniedMessage: String = "Not allowed."
  val TimeoutMessage: String = "Search took too long."
