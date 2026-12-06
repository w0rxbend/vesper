package com.worxbend.vesper.file

enum UploadRefusal:
  case Denied
  case Invalid
  case TooLarge
  case PartLimit
  case Quota
  case Limited
  case Unsupported
  case Incomplete
  case TooMany

object UploadRefusal:
  val InvalidMessage: String = "Request is invalid."
  val TooLargeMessage: String = "File is over the size limit."
  val QuotaMessage: String = "Account storage quota is exceeded."
  val IncompleteMessage: String = "Upload is incomplete."
  val PartSizeMessage: String = "Part size does not match."
  val PartLimitMessage: String = "A part is at most 64 MB."
  val DirectOnlyMessage: String = "Parts are uploaded directly to storage."
  val LengthMessage: String = "Content-Length is required."
