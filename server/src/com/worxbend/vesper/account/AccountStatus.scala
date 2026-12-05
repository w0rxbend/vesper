package com.worxbend.vesper.account

/** The status an account sets for itself. `Invisible` makes it appear offline to everyone else. */
enum AccountStatus:
  case Online, Idle, Dnd, Invisible

object AccountStatus:
  val Default: AccountStatus = Online

  def parse(raw: String): Option[AccountStatus] =
    raw match
      case "online" => Some(Online)
      case "idle" => Some(Idle)
      case "dnd" => Some(Dnd)
      case "invisible" => Some(Invisible)
      case _ => None

  /** Reads a stored value; the column CHECK only admits the four names. */
  def stored(raw: String): AccountStatus =
    parse(raw).getOrElse(throw IllegalStateException("Unknown account status."))

  def text(status: AccountStatus): String =
    status match
      case Online => "online"
      case Idle => "idle"
      case Dnd => "dnd"
      case Invisible => "invisible"
