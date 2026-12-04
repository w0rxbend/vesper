package com.worxbend.vesper.call

import org.apache.pekko.http.scaladsl.model.HttpResponse
import org.apache.pekko.http.scaladsl.model.StatusCodes

import com.worxbend.vesper.ApiError
import com.worxbend.vesper.room.RoomRefusal

/** Why a call request got no token. */
enum CallRefusal:
  /** The account is not a member of the room, or the room does not exist. */
  case Denied

  /** LiveKit credentials are not configured on this server. */
  case Unavailable

  /** A join was asked for while no call is up. */
  case Idle

object CallRefusal:
  val UnavailableMessage: String = "Calls are not available on this server."
  val IdleMessage: String = "No call is up in this room."

  def code(refusal: CallRefusal): String =
    refusal match
      case Denied => "denied"
      case Unavailable => "unavailable"
      case Idle => "idle"

  def message(refusal: CallRefusal): String =
    refusal match
      case Denied => RoomRefusal.DeniedMessage
      case Unavailable => UnavailableMessage
      case Idle => IdleMessage

  def response(refusal: CallRefusal): HttpResponse =
    val status = refusal match
      case Denied => StatusCodes.Forbidden
      case Unavailable => StatusCodes.ServiceUnavailable
      case Idle => StatusCodes.Conflict
    ApiError.response(status, code(refusal), message(refusal))
