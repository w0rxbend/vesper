package com.worxbend.vesper.socket

import com.worxbend.vesper.call.CallRefusal
import com.worxbend.vesper.call.CallStart
import com.worxbend.vesper.call.CallTicket
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId

import scala.util.Try

/** Messages a connection actor handles. */
enum ConnectionCommand:
  /** One complete client text frame within the size limit. */
  case ClientText(text: String)

  /** The client sent a frame over the size limit; the socket must close (1009). */
  case FrameTooLarge

  /** The client sent more commands than the rate limit allows; the socket must close (1008). */
  case RateLimited

  /** The client sent a binary frame, which this protocol does not use. */
  case BinaryFrame

  /** The client side of the socket is gone. */
  case Disconnected

  /** The account already holds the maximum number of open sockets; this one must close (1008). */
  case TooManySockets

  /** A frame from the hub, already rendered. */
  case Deliver(frame: String)

  /** Time to check that the session is still valid. */
  case CheckSession

  case SessionChecked(valid: Try[Boolean])
  case JoinChecked(roomId: RoomId, mode: Try[Option[CallMode]])
  case StartAnswered(roomId: RoomId, answer: Try[Either[CallRefusal, CallStart]])
  case AcceptAnswered(roomId: RoomId, answer: Try[Either[CallRefusal, CallTicket]])
  case DeclineAnswered(roomId: RoomId, answer: Try[Either[CallRefusal, Unit]])
