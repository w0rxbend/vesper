package com.worxbend.vesper.search

import java.util.UUID

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.RoomId

/** A search the route has already checked. `matchExpression` is server-built, never client text. */
final case class SearchRequest(
  matchExpression: String,
  roomId: Option[RoomId],
  authorId: Option[AccountId],
  hasFile: Boolean,
  beforeMillis: Option[Long],
  afterMillis: Option[Long],
  sort: SearchSort,
  offset: Int,
)

object SearchRequest:
  def parse(params: Map[String, String]): Either[SearchRefusal, SearchRequest] =
    for
      expression <- SearchQuery.matchExpression(params.getOrElse("q", ""))
      roomId <- optionalId(params.get("roomId"), RoomId.apply)
      authorId <- optionalId(params.get("authorId"), AccountId.apply)
      hasFile <- fileFilter(params.get("has"))
      beforeMillis <- optionalMillis(params.get("before"))
      afterMillis <- optionalMillis(params.get("after"))
      sort <- sortOf(params.get("sort"))
      offset <- offsetOf(params.get("offset"))
    yield SearchRequest(expression, roomId, authorId, hasFile, beforeMillis, afterMillis, sort, offset)

  private def optionalId[A](raw: Option[String], build: String => A): Either[SearchRefusal, Option[A]] =
    raw match
      case None => Right(None)
      case Some(text) => canonical(text).map(id => Some(build(id)))

  private def canonical(raw: String): Either[SearchRefusal, String] =
    try Right(UUID.fromString(raw).toString)
    catch case _: IllegalArgumentException => invalid

  private def fileFilter(raw: Option[String]): Either[SearchRefusal, Boolean] =
    raw match
      case None => Right(false)
      case Some("file") => Right(true)
      case Some(_) => invalid

  private def optionalMillis(raw: Option[String]): Either[SearchRefusal, Option[Long]] =
    raw match
      case None => Right(None)
      case Some(text) => parseMillis(text).map(Some(_))

  private def parseMillis(text: String): Either[SearchRefusal, Long] =
    try Right(text.toLong)
    catch case _: NumberFormatException => invalid

  private def sortOf(raw: Option[String]): Either[SearchRefusal, SearchSort] =
    raw match
      case None => Right(SearchSort.Relevance)
      case Some("relevance") => Right(SearchSort.Relevance)
      case Some("recent") => Right(SearchSort.Recent)
      case Some(_) => invalid

  private def offsetOf(raw: Option[String]): Either[SearchRefusal, Int] =
    raw match
      case None => Right(0)
      case Some(text) => parseOffset(text)

  private def parseOffset(text: String): Either[SearchRefusal, Int] =
    try
      val parsed = text.toInt
      if parsed < 0 || parsed > Search.MaxHits then invalid else Right(parsed)
    catch case _: NumberFormatException => invalid

  private def invalid: Either[SearchRefusal, Nothing] =
    Left(SearchRefusal.Invalid(SearchRefusal.InvalidRequest))
