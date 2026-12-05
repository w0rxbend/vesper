package com.worxbend.vesper.profile

import java.nio.charset.StandardCharsets
import java.util.UUID

import scala.util.Try

/**
 * The whitelist for the per-account settings document.
 *
 * `normalize` keeps only known sections and fields, fills every missing field with
 * its default, and refuses a present field with a bad value, naming it. The result
 * is always the full document, so a stored copy never lacks a field the client reads.
 */
object SettingsDocument:
  val MaxBytes: Int = 8 * 1024
  val MaxPinnedRooms: Int = 50

  /** SQL for an account's `privacy.showStatus` (1 or 0); an account without settings shows its status. */
  def showStatusSql(accountColumn: String): String =
    "COALESCE((SELECT json_extract(document, '$.privacy.showStatus') FROM account_settings " +
      s"WHERE account_settings.account_id = $accountColumn), 1)"

  def defaults: ujson.Obj =
    ujson.Obj.from(Sections.map((name, fields) => name -> sectionDefaults(fields)))

  /** The full document built from `raw`, or a message naming the first bad field. */
  def normalize(raw: ujson.Value): Either[String, ujson.Obj] =
    raw match
      case document: ujson.Obj =>
        if utf8Size(document) > MaxBytes then Left("settings is larger than 8 KiB.")
        else normalizedSections(document)
      case _ => Left("settings must be an object.")

  private enum Rule:
    case OneOf(allowed: Vector[String])
    case Flag(default: Boolean)
    case Between(min: Double, max: Double, default: Double)
    case RoomIds

  private val Sections: Vector[(String, Vector[(String, Rule)])] = Vector(
    "appearance" -> Vector(
      "theme" -> Rule.OneOf(Vector("night-glass", "midnight", "daylight")),
      "density" -> Rule.OneOf(Vector("cozy", "compact")),
      "fontScale" -> Rule.Between(0.875, 1.25, 1.0),
      "reduceMotion" -> Rule.OneOf(Vector("system", "on", "off")),
      "messageLayout" -> Rule.OneOf(Vector("bubbles", "compact")),
      "showAvatars" -> Rule.Flag(true),
    ),
    "notifications" -> Vector(
      "rings" -> Rule.Flag(true),
      "messages" -> Rule.OneOf(Vector("all", "mentions-direct", "none")),
      "sounds" -> Rule.Flag(true),
      "desktop" -> Rule.Flag(true),
      "badge" -> Rule.Flag(true),
    ),
    "calls" -> Vector(
      "joinMuted" -> Rule.Flag(false),
      "joinCameraOff" -> Rule.Flag(true),
      "noiseSuppression" -> Rule.Flag(true),
      "echoCancellation" -> Rule.Flag(true),
      "autoGainControl" -> Rule.Flag(true),
    ),
    "privacy" -> Vector("showStatus" -> Rule.Flag(true)),
    "rooms" -> Vector(
      "sort" -> Rule.OneOf(Vector("activity", "name")),
      "pinned" -> Rule.RoomIds,
    ),
  )

  private def normalizedSections(document: ujson.Obj): Either[String, ujson.Obj] =
    objectOf(Sections)((name, fields) => section(document, name, fields).map(name -> _))

  private def section(document: ujson.Obj, name: String, fields: Vector[(String, Rule)]): Either[String, ujson.Obj] =
    document.value.get(name) match
      case None => Right(sectionDefaults(fields))
      case Some(provided: ujson.Obj) =>
        objectOf(fields)((field, rule) => fieldEntry(provided, s"settings.$name.$field", field, rule))
      case Some(_) => Left(s"settings.$name must be an object.")

  private def fieldEntry(
    provided: ujson.Obj,
    path: String,
    field: String,
    rule: Rule,
  ): Either[String, (String, ujson.Value)] =
    fieldValue(provided.value.get(field), rule).toRight(s"$path is invalid.").map(field -> _)

  // Builds an object entry by entry and stops at the first refusal.
  private def objectOf[A](items: Vector[A])(
    entry: A => Either[String, (String, ujson.Value)],
  ): Either[String, ujson.Obj] =
    items
      .foldLeft[Either[String, Vector[(String, ujson.Value)]]](Right(Vector.empty))((built, item) =>
        built.flatMap(done => entry(item).map(done :+ _)),
      )
      .map(pairs => ujson.Obj.from(pairs))

  private def sectionDefaults(fields: Vector[(String, Rule)]): ujson.Obj =
    ujson.Obj.from(fields.map((field, rule) => field -> defaultOf(rule)))

  // None means the provided value is not allowed; an absent field takes the default.
  private def fieldValue(provided: Option[ujson.Value], rule: Rule): Option[ujson.Value] =
    provided match
      case None => Some(defaultOf(rule))
      case Some(value) => checked(value, rule)

  private def checked(value: ujson.Value, rule: Rule): Option[ujson.Value] =
    (rule, value) match
      case (Rule.OneOf(allowed), ujson.Str(text)) if allowed.contains(text) => Some(value)
      case (Rule.Flag(_), flag: ujson.Bool) => Some(flag)
      case (Rule.Between(min, max, _), ujson.Num(number)) if number >= min && number <= max => Some(value)
      case (Rule.RoomIds, ujson.Arr(items)) => roomIds(items.toVector)
      case _ => None

  private def roomIds(items: Vector[ujson.Value]): Option[ujson.Value] =
    val parsed = items.map {
      case ujson.Str(text) => canonicalUuid(text)
      case _ => None
    }
    if parsed.exists(_.isEmpty) then None
    else
      val unique = parsed.flatten.distinct
      if unique.length > MaxPinnedRooms then None else Some(ujson.Arr.from(unique.map(ujson.Str(_))))

  private def canonicalUuid(text: String): Option[String] =
    Try(UUID.fromString(text).toString).toOption.filter(_ == text.toLowerCase(java.util.Locale.ROOT))

  private def defaultOf(rule: Rule): ujson.Value =
    rule match
      case Rule.OneOf(allowed) => ujson.Str(allowed.head)
      case Rule.Flag(default) => ujson.Bool(default)
      case Rule.Between(_, _, default) => ujson.Num(default)
      case Rule.RoomIds => ujson.Arr()

  private def utf8Size(document: ujson.Value): Int =
    document.render().getBytes(StandardCharsets.UTF_8).length
