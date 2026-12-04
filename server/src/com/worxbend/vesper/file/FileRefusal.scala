package com.worxbend.vesper.file

enum FileRefusal:
  case Denied
  case TooLarge
  case Unsupported
  case TooMany

object FileRefusal:
  val DeniedMessage: String = "Not allowed."
  val TooLargeMessage: String = "File is over 25 MB."
  val UnsupportedMessage: String = "That file type is not allowed."
  val TooManyMessage: String = "A message can carry at most 10 files."
