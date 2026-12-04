package com.worxbend.vesper.socket

import java.util.UUID

import org.apache.pekko.actor.typed.Behavior
import org.apache.pekko.actor.typed.PostStop
import org.apache.pekko.actor.typed.scaladsl.ActorContext
import org.apache.pekko.actor.typed.scaladsl.Behaviors
import org.apache.pekko.stream.QueueOfferResult

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountRefusal
import com.worxbend.vesper.account.JsonBody
import com.worxbend.vesper.account.Sessions
import com.worxbend.vesper.call.CallRefusal
import com.worxbend.vesper.call.CallStart
import com.worxbend.vesper.call.Calls
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.Rooms

import scala.concurrent.ExecutionContext
import scala.concurrent.Future
import scala.concurrent.duration.FiniteDuration
import scala.util.Failure
import scala.util.Success
import scala.util.Try

/** What every connection actor shares. */
final class SocketServices(
  val hub: RoomHub,
  val rooms: Rooms,
  val calls: Calls,
  val sessions: Sessions,
  val database: ExecutionContext,
  val sessionCheckEvery: FiniteDuration,
)

/** The signed-in account behind one socket and the raw session token it opened with. */
final case class SocketOwner(accountId: AccountId, rawToken: String)

/**
 * One actor per open socket. It parses client commands, runs their database
 * work as Futures on the database pool (never inside the actor), and writes
 * frames to the socket's bounded outbound queue.
 *
 * The socket closes when the session dies (re-checked every minute), when the
 * client breaks the frame size or command rate limits, when a command targets a
 * room the account is not a member of, or when the client is too slow to drain
 * its outbound queue.
 */
object ConnectionActor:
  def apply(owner: SocketOwner, services: SocketServices, outgoing: Outbound): Behavior[ConnectionCommand] =
    Behaviors.withTimers { timers =>
      Behaviors.setup { context =>
        services.hub.attach(owner.accountId, context.self)
        timers.startTimerWithFixedDelay(ConnectionCommand.CheckSession, services.sessionCheckEvery)
        new Connection(owner, services, outgoing, context).behavior
      }
    }

  /** WebSocket close codes the closing frame reports (see SocketJson.closing). */
  val PolicyViolation: Int = 1008
  val MessageTooBig: Int = 1009
  val SessionEnded: Int = 4401

private final class Connection(
  owner: SocketOwner,
  services: SocketServices,
  outgoing: Outbound,
  context: ActorContext[ConnectionCommand],
):
  private val accountId = owner.accountId
  private var viewing: Set[RoomId] = Set.empty
  // Joins whose membership check is still running. A leave that arrives first
  // removes the room here, so the late answer does not make the socket a viewer.
  private var pendingJoins: Set[RoomId] = Set.empty

  val behavior: Behavior[ConnectionCommand] =
    Behaviors
      .receiveMessage[ConnectionCommand] {
        case ConnectionCommand.ClientText(text) => onClient(text)
        case ConnectionCommand.Deliver(frame) => send(frame)
        case ConnectionCommand.CheckSession => checkSession()
        case ConnectionCommand.SessionChecked(valid) => sessionChecked(valid)
        case ConnectionCommand.JoinChecked(roomId, mode) => joinChecked(roomId, mode)
        case ConnectionCommand.StartAnswered(roomId, answer) => startAnswered(roomId, answer)
        case ConnectionCommand.AcceptAnswered(roomId, answer) =>
          answer match
            case Success(Right(ticket)) => send(SocketJson.token(roomId, ticket))
            case Success(Left(refusal)) => refuse(refusal)
            case Failure(cause) => failed(cause)
        case ConnectionCommand.DeclineAnswered(_, answer) =>
          answer match
            case Success(Right(())) => Behaviors.same
            case Success(Left(refusal)) => refuse(refusal)
            case Failure(cause) => failed(cause)
        case ConnectionCommand.FrameTooLarge =>
          close("too_large", "Frame is larger than 16 KiB.", ConnectionActor.MessageTooBig)
        case ConnectionCommand.RateLimited =>
          close("rate_limited", "Too many commands.", ConnectionActor.PolicyViolation)
        case ConnectionCommand.BinaryFrame => send(SocketJson.error("invalid", AccountRefusal.InvalidRequest))
        case ConnectionCommand.TooManySockets =>
          close(
            "too_many_sockets",
            s"At most ${RoomSocket.MaxSocketsPerAccount} sockets per account.",
            ConnectionActor.PolicyViolation,
          )
        case ConnectionCommand.Disconnected => Behaviors.stopped
      }
      .receiveSignal { case (_, PostStop) =>
        services.hub.detach(accountId, context.self)
        outgoing.finish()
        Behaviors.same
      }

  private def onClient(text: String): Behavior[ConnectionCommand] =
    ClientCommand.parse(text) match
      case ClientCommand.Join(roomId) =>
        pendingJoins += roomId
        onDatabase(services.rooms.memberCallMode(accountId, roomId))(ConnectionCommand.JoinChecked(roomId, _))
      case ClientCommand.Leave(roomId) =>
        pendingJoins -= roomId
        if viewing.contains(roomId) then
          viewing -= roomId
          services.hub.unview(roomId, accountId, context.self)
        Behaviors.same
      case ClientCommand.StartCall(roomId, mode) =>
        onDatabase(services.calls.start(accountId, roomId, mode))(ConnectionCommand.StartAnswered(roomId, _))
      case ClientCommand.AcceptRing(roomId) =>
        onDatabase(services.calls.join(accountId, roomId))(ConnectionCommand.AcceptAnswered(roomId, _))
      case ClientCommand.DeclineRing(roomId) =>
        onDatabase(services.calls.decline(accountId, roomId))(ConnectionCommand.DeclineAnswered(roomId, _))
      case ClientCommand.Ping => send(SocketJson.pong)
      case ClientCommand.Invalid => send(SocketJson.error("invalid", AccountRefusal.InvalidRequest))

  private def joinChecked(roomId: RoomId, mode: Try[Option[CallMode]]): Behavior[ConnectionCommand] =
    if !pendingJoins.contains(roomId) then Behaviors.same
    else
      pendingJoins -= roomId
      viewChecked(roomId, mode)

  private def viewChecked(roomId: RoomId, mode: Try[Option[CallMode]]): Behavior[ConnectionCommand] =
    mode match
      case Success(Some(storedMode)) =>
        viewing += roomId
        services.hub.view(roomId, accountId, context.self, storedMode)
        Behaviors.same
      case Success(None) => refuse(CallRefusal.Denied)
      case Failure(cause) => failed(cause)

  private def startAnswered(roomId: RoomId, answer: Try[Either[CallRefusal, CallStart]]): Behavior[ConnectionCommand] =
    answer match
      case Success(Right(CallStart.Opened(ticket))) => send(SocketJson.token(roomId, ticket))
      case Success(Right(CallStart.Running(ticket))) => send(SocketJson.token(roomId, ticket))
      case Success(Left(refusal)) => refuse(refusal)
      case Failure(cause) => failed(cause)

  private def checkSession(): Behavior[ConnectionCommand] =
    onDatabase(services.sessions.account(owner.rawToken, System.currentTimeMillis()).isRight)(
      ConnectionCommand.SessionChecked.apply,
    )

  private def sessionChecked(valid: Try[Boolean]): Behavior[ConnectionCommand] =
    valid match
      case Success(true) => Behaviors.same
      case Success(false) => close("unauthenticated", AccountRefusal.UnauthenticatedMessage, ConnectionActor.SessionEnded)
      case Failure(cause) =>
        // A database hiccup is not proof the session ended; try again at the next tick.
        context.log.warn("Session re-check failed: {}", cause.toString)
        Behaviors.same

  /** A non-member command closes the socket; the other refusals are reported and the socket stays. */
  private def refuse(refusal: CallRefusal): Behavior[ConnectionCommand] =
    refusal match
      case CallRefusal.Denied =>
        offer(SocketJson.error(CallRefusal.code(refusal), CallRefusal.message(refusal)))
        Behaviors.stopped
      case CallRefusal.Unavailable | CallRefusal.Idle =>
        send(SocketJson.error(CallRefusal.code(refusal), CallRefusal.message(refusal)))

  private def failed(cause: Throwable): Behavior[ConnectionCommand] =
    context.log.error("Socket command failed: {}", cause.toString)
    send(SocketJson.error("internal", "Internal error."))

  private def close(code: String, detail: String, closeCode: Int): Behavior[ConnectionCommand] =
    offer(SocketJson.closing(code, detail, closeCode))
    Behaviors.stopped

  private def onDatabase[A](work: => A)(reply: Try[A] => ConnectionCommand): Behavior[ConnectionCommand] =
    context.pipeToSelf(Future(work)(using services.database))(reply)
    Behaviors.same

  private def send(frame: String): Behavior[ConnectionCommand] =
    if offer(frame) then Behaviors.same else Behaviors.stopped

  /**
   * Queues one frame and answers whether the socket is still usable. A client that
   * leaves a full queue unread is too slow to keep: its socket is hung up once and
   * the actor stops. Any later answer (closed or failed queue) also stops the actor,
   * without touching the queue again.
   */
  private def offer(frame: String): Boolean =
    outgoing.offer(frame) match
      case QueueOfferResult.Enqueued => true
      case QueueOfferResult.Dropped =>
        context.log.info(
          "Closing a socket of account {}: it left {} frames unread.",
          accountId.text,
          RoomSocket.OutboundCapacity,
        )
        outgoing.hangUp()
        false
      case QueueOfferResult.QueueClosed => false
      case _: QueueOfferResult.Failure => false

/** Client-to-server commands. */
private enum ClientCommand:
  case Join(roomId: RoomId)
  case Leave(roomId: RoomId)
  case StartCall(roomId: RoomId, mode: CallMode)
  case AcceptRing(roomId: RoomId)
  case DeclineRing(roomId: RoomId)
  case Ping
  case Invalid

private object ClientCommand:
  def parse(text: String): ClientCommand =
    JsonBody.fields(text) match
      case Left(_) => Invalid
      case Right(fields) =>
        JsonBody.text(fields, "type") match
          case Right("join") => withRoom(fields)(Join.apply)
          case Right("leave") => withRoom(fields)(Leave.apply)
          case Right("startCall") => withRoom(fields)(roomId => startCall(fields, roomId))
          case Right("acceptRing") => withRoom(fields)(AcceptRing.apply)
          case Right("declineRing") => withRoom(fields)(DeclineRing.apply)
          case Right("ping") => Ping
          case _ => Invalid

  private def startCall(fields: ujson.Obj, roomId: RoomId): ClientCommand =
    JsonBody.text(fields, "mode") match
      case Right("voice") => StartCall(roomId, CallMode.Voice)
      case Right("video") => StartCall(roomId, CallMode.Video)
      case _ => Invalid

  private def withRoom(fields: ujson.Obj)(build: RoomId => ClientCommand): ClientCommand =
    JsonBody.text(fields, "roomId").toOption.flatMap(canonicalUuid) match
      case Some(raw) => build(RoomId(raw))
      case None => Invalid

  private def canonicalUuid(raw: String): Option[String] =
    Try(UUID.fromString(raw).toString).toOption
