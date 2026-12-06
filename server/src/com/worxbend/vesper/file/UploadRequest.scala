package com.worxbend.vesper.file

import java.util.UUID

import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId

/** JSON for the upload routes. Declared media type is required and then ignored: sniffing decides. */
object UploadRequest:
  final case class Create(roomId: RoomId, name: String, byteSize: Long, mediaType: String)
  final case class Finish(messageId: MessageId)

  def create(raw: String): Either[UploadRefusal, Create] =
    obj(raw).flatMap(readCreate)

  def finish(raw: String): Either[UploadRefusal, Finish] =
    obj(raw).flatMap(value => text(value, "messageId").flatMap(message).map(Finish.apply))

  def numbers(raw: String): Either[UploadRefusal, Vector[Int]] =
    obj(raw).flatMap(readNumbers)

  private def readCreate(value: ujson.Obj): Either[UploadRefusal, Create] =
    text(value, "roomId").flatMap(room).flatMap { roomId =>
      text(value, "name").flatMap { name =>
        text(value, "mediaType").flatMap(mediaType).flatMap { declared =>
          whole(value, "byteSize").map(size => Create(roomId, name, size, declared))
        }
      }
    }

  private def readNumbers(value: ujson.Obj): Either[UploadRefusal, Vector[Int]] =
    value.value.get("numbers") match
      case Some(arr: ujson.Arr) => numbersOf(arr.arr.toVector)
      case _ => invalid

  private def numbersOf(fields: Vector[ujson.Value]): Either[UploadRefusal, Vector[Int]] =
    if fields.isEmpty || fields.length > PartPlan.MaxSignedParts then invalid
    else collect(fields, 0, Vector.empty)

  private def collect(
    fields: Vector[ujson.Value],
    index: Int,
    loaded: Vector[Int],
  ): Either[UploadRefusal, Vector[Int]] =
    if index == fields.length then distinct(loaded)
    else
      partNumber(fields(index)) match
        case Left(refusal) => Left(refusal)
        case Right(number) => collect(fields, index + 1, loaded :+ number)

  private def distinct(numbers: Vector[Int]): Either[UploadRefusal, Vector[Int]] =
    if numbers.distinct.length == numbers.length then Right(numbers) else invalid

  private def partNumber(field: ujson.Value): Either[UploadRefusal, Int] =
    field match
      case num: ujson.Num if num.num.isWhole && num.num >= 1 && num.num <= Int.MaxValue =>
        Right(num.num.toInt)
      case _ => invalid

  private def obj(raw: String): Either[UploadRefusal, ujson.Obj] =
    try
      ujson.read(raw) match
        case value: ujson.Obj => Right(value)
        case _ => invalid
    catch
      case _: ujson.ParseException => invalid
      case _: ujson.IncompleteParseException => invalid

  private def text(value: ujson.Obj, name: String): Either[UploadRefusal, String] =
    value.value.get(name) match
      case Some(field: ujson.Str) if field.str.nonEmpty => Right(field.str)
      case _ => invalid

  private def whole(value: ujson.Obj, name: String): Either[UploadRefusal, Long] =
    value.value.get(name) match
      case Some(num: ujson.Num) if num.num.isWhole && num.num >= 0 && num.num <= PartPlan.MaxObjectBytes =>
        Right(num.num.toLong)
      case _ => invalid

  private def room(raw: String): Either[UploadRefusal, RoomId] =
    uuid(raw).map(RoomId.apply)

  private def message(raw: String): Either[UploadRefusal, MessageId] =
    uuid(raw).map(MessageId.apply)

  private def uuid(raw: String): Either[UploadRefusal, String] =
    try
      val parsed = UUID.fromString(raw).toString
      if parsed == raw then Right(parsed) else invalid
    catch case _: IllegalArgumentException => invalid

  private def mediaType(raw: String): Either[UploadRefusal, String] =
    if raw.length > MediaTypeLimit || raw.exists(blocked) then invalid else Right(raw)

  private def blocked(ch: Char): Boolean =
    ch <= ' ' || ch >= 127.toChar

  private def invalid: Either[UploadRefusal, Nothing] =
    Left(UploadRefusal.Invalid)

  private val MediaTypeLimit: Int = 127
