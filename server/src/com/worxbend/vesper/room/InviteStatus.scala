package com.worxbend.vesper.room

enum InviteStatus:
  case Pending, Accepted, Revoked

object InviteStatus:
  def parse(stored: String): InviteStatus =
    stored match
      case "pending" => Pending
      case "accepted" => Accepted
      case "revoked" => Revoked
      case _ => throw IllegalStateException("Unknown invite status.")

  def text(status: InviteStatus): String =
    status match
      case Pending => "pending"
      case Accepted => "accepted"
      case Revoked => "revoked"
