package com.worxbend.vesper.message

enum DeletionStatus:
  case Pending, Accepted, Declined, Cancelled

object DeletionStatus:
  def parse(stored: String): DeletionStatus =
    stored match
      case "pending" => Pending
      case "declined" => Declined
      case "cancelled" => Cancelled
      case _ => throw IllegalStateException("Unknown deletion status.")

  def text(status: DeletionStatus): String =
    status match
      case Pending => "pending"
      case Accepted => "accepted"
      case Declined => "declined"
      case Cancelled => "cancelled"
