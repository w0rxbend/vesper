package com.worxbend.vesper.message

import java.util.UUID

object MessageFields:
  /** Matches MESSAGE_MAX in web/src/features/room/Composer.tsx. */
  val MaxBodyChars: Int = 8000

  def body(raw: String): Either[MessageRefusal, String] =
    val plain = SearchText.dropMarkers(raw)
    if raw.length <= MaxBodyChars && plain.nonEmpty then Right(plain)
    else Left(MessageRefusal.Invalid(MessageRefusal.InvalidBody))

  def messageId(raw: String): Either[MessageRefusal, MessageId] =
    parsedUuid(raw).map(MessageId.apply)

  def clientMessageId(raw: String): Either[MessageRefusal, ClientMessageId] =
    parsedUuid(raw).map(ClientMessageId.apply)

  private def parsedUuid(raw: String): Either[MessageRefusal, String] =
    try Right(UUID.fromString(raw).toString)
    catch case _: IllegalArgumentException => Left(MessageRefusal.Invalid(MessageRefusal.InvalidRequest))
