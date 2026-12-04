package com.worxbend.vesper.call

import java.util.UUID

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.CallLine
import com.worxbend.vesper.message.ClientMessageId
import com.worxbend.vesper.message.Message
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.message.Messages
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.LiveCallRow
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.Rooms

/** What a member gets back to enter the call: the browser LiveKit URL and a token. */
final case class CallTicket(url: String, token: String, mode: CallMode)

/** A call that was just opened: the facts presence tracking and ringing need. */
final case class CallOpening(
  roomId: RoomId,
  callId: String,
  mode: CallMode,
  startedAt: Long,
  starterId: AccountId,
  memberIds: Vector[AccountId],
)

/** A call that the database says is up, with the members of its room. */
final case class LiveCall(row: LiveCallRow, memberIds: Vector[AccountId])

enum CallStart:
  /** This request opened the call; exactly one call_started row was written. */
  case Opened(ticket: CallTicket)

  /** A call was already up; the ticket is for that call and nothing was written. */
  case Running(ticket: CallTicket)

/**
 * The database side of calls: who may start or join, the call_started and
 * call_ended rows, and token minting.
 *
 * Every method blocks on JDBC and must run on the database dispatcher.
 * `onOpened` runs after the call_started row is committed; App wires it to the
 * ring and to call presence tracking.
 */
final class Calls(
  store: Store,
  rooms: Rooms,
  messages: Messages,
  tokens: JoinTokens,
  browserUrl: String,
  onOpened: CallOpening => Unit,
):
  def start(accountId: AccountId, roomId: RoomId, mode: CallMode): Either[CallRefusal, CallStart] =
    if !tokens.available then Left(CallRefusal.Unavailable)
    else
      store.transact(sql => claim(sql, accountId, roomId, mode)) match
        case Left(refusal) => Left(refusal)
        case Right(Claimed.Fresh(member, opening, message)) =>
          messages.publish(message)
          onOpened(opening)
          ticket(member, roomId, opening.mode).map(CallStart.Opened.apply)
        case Right(Claimed.Existing(member, runningMode)) =>
          ticket(member, roomId, runningMode).map(CallStart.Running.apply)

  /** A token for the call that is up. Joining changes nothing in the database. */
  def join(accountId: AccountId, roomId: RoomId): Either[CallRefusal, CallTicket] =
    if !tokens.available then Left(CallRefusal.Unavailable)
    else
      val found = store.read { sql =>
        rooms.memberCard(sql, roomId, accountId).map(member => (member, rooms.currentCall(sql, roomId)))
      }
      found match
        case None => Left(CallRefusal.Denied)
        case Some((_, None)) => Left(CallRefusal.Idle)
        case Some((member, Some(active))) => ticket(member, roomId, active.mode)

  /** Declining is only a membership check; it mints nothing and changes nothing. */
  def decline(accountId: AccountId, roomId: RoomId): Either[CallRefusal, Unit] =
    if rooms.isMember(accountId, roomId) then Right(()) else Left(CallRefusal.Denied)

  /**
   * Ends call `callId` and writes its one call_ended row, published to viewers.
   * None when that call already ended (a duplicate or late end), in which case
   * nothing is written.
   */
  def end(roomId: RoomId, callId: String): Option[Message] =
    val ended = store.transact { sql =>
      rooms.endCall(sql, roomId, callId).map { mode =>
        val authorId = messages.authorOf(sql, MessageId(callId)).getOrElse(roomCreator(sql, roomId))
        messages.appendCallEnded(sql, freshLine(roomId, authorId), mode, System.currentTimeMillis())
      }
    }
    ended.foreach(messages.publish)
    ended

  /** Every call the database says is up, for startup and reconcile. */
  def liveCalls(): Vector[LiveCall] =
    store.read(sql => rooms.liveCalls(sql).map(row => LiveCall(row, rooms.memberIds(sql, row.roomId))))

  private def claim(
    sql: Sql,
    accountId: AccountId,
    roomId: RoomId,
    mode: CallMode,
  ): Either[CallRefusal, Claimed] =
    rooms.memberCard(sql, roomId, accountId) match
      case None => Left(CallRefusal.Denied)
      case Some(member) =>
        rooms.currentCall(sql, roomId) match
          case Some(active) => Right(Claimed.Existing(member, active.mode))
          case None =>
            // The call id is the call_started message id, so the row and the call cannot drift apart.
            val line = freshLine(roomId, accountId)
            val callId = line.messageId.text
            if !rooms.claimIdleCall(sql, roomId, mode, callId) then
              throw IllegalStateException("Room left idle state inside the write transaction.")
            val startedAt = System.currentTimeMillis()
            val message = messages.appendCallStarted(sql, line, mode, startedAt)
            val opening = CallOpening(roomId, callId, mode, startedAt, accountId, rooms.memberIds(sql, roomId))
            Right(Claimed.Fresh(member, opening, message))

  private def ticket(member: AccountCard, roomId: RoomId, mode: CallMode): Either[CallRefusal, CallTicket] =
    tokens.mint(member, roomId) match
      case Some(token) => Right(CallTicket(browserUrl, token, mode))
      case None => Left(CallRefusal.Unavailable)

  private def roomCreator(sql: Sql, roomId: RoomId): AccountId =
    rooms.facts(sql, roomId) match
      case Some(facts) => facts.creatorId
      case None => throw IllegalStateException("A call row points at a missing room.")

  private def freshLine(roomId: RoomId, authorId: AccountId): CallLine =
    new CallLine(MessageId(UUID.randomUUID().toString), roomId, authorId, ClientMessageId(UUID.randomUUID().toString))

  private enum Claimed:
    case Fresh(member: AccountCard, opening: CallOpening, message: Message)
    case Existing(member: AccountCard, mode: CallMode)
