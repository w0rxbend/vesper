package com.worxbend.vesper.socket

import org.apache.pekko.actor.typed.ActorRef
import org.apache.pekko.actor.typed.Behavior
import org.apache.pekko.actor.typed.scaladsl.ActorContext
import org.apache.pekko.actor.typed.scaladsl.Behaviors
import org.apache.pekko.actor.typed.scaladsl.TimerScheduler

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.call.CallNotices
import com.worxbend.vesper.call.CallOpening
import com.worxbend.vesper.message.Message
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.Invite
import com.worxbend.vesper.room.IssuedInvite
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.RoomNotices

import scala.concurrent.duration.FiniteDuration
import scala.util.Failure
import scala.util.Success
import scala.util.Try

/**
 * Front door to the hub actor. Every method is a fire-and-forget message, so it
 * is safe to call from any thread, including database Futures.
 */
final class RoomHub(actor: ActorRef[RoomHub.Command]) extends CallNotices, RoomNotices:
  def attach(accountId: AccountId, connection: ActorRef[ConnectionCommand]): Unit =
    actor ! RoomHub.Attach(accountId, connection)

  def detach(accountId: AccountId, connection: ActorRef[ConnectionCommand]): Unit =
    actor ! RoomHub.Detach(accountId, connection)

  def view(roomId: RoomId, accountId: AccountId, connection: ActorRef[ConnectionCommand], storedMode: CallMode): Unit =
    actor ! RoomHub.View(roomId, accountId, connection, storedMode)

  def unview(roomId: RoomId, accountId: AccountId, connection: ActorRef[ConnectionCommand]): Unit =
    actor ! RoomHub.Unview(roomId, accountId, connection)

  /**
   * A new message goes to every socket of every member, not only to the room's viewers, so
   * room lists, unread counts, and message notifications follow rooms that are not on screen.
   */
  def posted(message: Message, memberIds: Vector[AccountId]): Unit =
    push(memberIds, SocketJson.posted(message))

  /** A file goes where its message went, so a client never stores a message without its files. */
  def shared(file: SharedFile, memberIds: Vector[AccountId]): Unit =
    push(memberIds, SocketJson.file(file))

  def ring(opening: CallOpening): Unit =
    actor ! RoomHub.Ring(opening)

  def callChanged(
    roomId: RoomId,
    callId: String,
    mode: CallMode,
    participants: Vector[AccountId],
    memberIds: Vector[AccountId],
  ): Unit =
    actor ! RoomHub.CallChanged(roomId, callId, mode, participants, memberIds)

  def callEnded(roomId: RoomId, callId: String, memberIds: Vector[AccountId]): Unit =
    actor ! RoomHub.CallEnded(roomId, callId, memberIds)

  /** A message was deleted; viewers of its room get a `messageDeleted` frame. */
  def deleted(roomId: RoomId, messageId: MessageId): Unit =
    actor ! RoomHub.ToViewers(roomId, SocketJson.messageDeleted(roomId, messageId))

  /** The settings document changed; every socket of the account gets a `settings` frame. */
  def settingsChanged(accountId: AccountId, version: Long): Unit =
    push(Vector(accountId), SocketJson.settings(version))

  /** Sends the presence frame, if any, and updates whether rosters may list the account. */
  def presenceShifted(shift: PresenceShift): Unit =
    actor ! RoomHub.PresenceChanged(shift)

  def invited(issued: IssuedInvite): Unit =
    push(Vector(issued.invite.toId), SocketJson.invite(issued))

  def inviteDeclined(invite: Invite): Unit =
    push(Vector(invite.fromId), SocketJson.inviteDeclined(invite))

  def markedRead(accountId: AccountId, roomId: RoomId, messageId: MessageId): Unit =
    push(Vector(accountId), SocketJson.read(roomId, messageId))

  private def push(accountIds: Vector[AccountId], frame: String): Unit =
    actor ! RoomHub.ToAccounts(accountIds, frame)

/**
 * Routes frames to open sockets. It holds only in-memory state and never blocks:
 *
 * - `sockets`: every open socket per account (messages, files, rings, and call frames go here);
 * - `viewers`: sockets that joined a room view (roster, deletions);
 * - `calls`: the latest call snapshot per live room, replayed to a new viewer;
 * - `leaving`: accounts whose last socket closed less than the disconnect grace ago;
 * - `shown`: accounts others may see, as presence last reported them. Rosters list
 *   only these, so an invisible account, or one hiding its status, never appears
 *   as "here". An account is left out until its first report arrives.
 *
 * Presence: an account's first socket reports it online. Its last socket closing
 * starts the grace timer; a socket that attaches before the timer fires (a page
 * reload) cancels it and nothing is reported. Otherwise it is reported offline.
 *
 * Frames are rendered once per broadcast and the same string is sent to every
 * recipient.
 */
object RoomHub:
  sealed trait Command
  final case class Attach(accountId: AccountId, connection: ActorRef[ConnectionCommand]) extends Command
  final case class Detach(accountId: AccountId, connection: ActorRef[ConnectionCommand]) extends Command
  final case class View(roomId: RoomId, accountId: AccountId, connection: ActorRef[ConnectionCommand], storedMode: CallMode)
      extends Command
  final case class Unview(roomId: RoomId, accountId: AccountId, connection: ActorRef[ConnectionCommand]) extends Command
  final case class Ring(opening: CallOpening) extends Command
  final case class CallChanged(
    roomId: RoomId,
    callId: String,
    mode: CallMode,
    participants: Vector[AccountId],
    memberIds: Vector[AccountId],
  ) extends Command
  final case class CallEnded(roomId: RoomId, callId: String, memberIds: Vector[AccountId]) extends Command
  final case class ToAccounts(accountIds: Vector[AccountId], frame: String) extends Command
  final case class ToViewers(roomId: RoomId, frame: String) extends Command
  final case class PresenceChanged(shift: PresenceShift) extends Command
  private final case class Dropped(accountId: AccountId, connection: ActorRef[ConnectionCommand]) extends Command
  private final case class GraceOver(accountId: AccountId) extends Command
  private final case class PresenceAnswered(answer: Try[PresenceShift]) extends Command

  def apply(disconnectGrace: FiniteDuration, presence: PresenceFeed): Behavior[Command] =
    Behaviors.withTimers { timers =>
      Behaviors.setup(context => new Hub(context, timers, new PresenceTiming(disconnectGrace, presence)).behavior)
    }

  private final class PresenceTiming(val disconnectGrace: FiniteDuration, val feed: PresenceFeed)

  private final case class GraceKey(accountId: AccountId)

  private type Sockets = Map[AccountId, Set[ActorRef[ConnectionCommand]]]

  private final case class LiveCall(callId: String, mode: CallMode, participants: Vector[AccountId])

  private final class Hub(context: ActorContext[Command], timers: TimerScheduler[Command], presence: PresenceTiming):
    private var sockets: Sockets = Map.empty
    private var leaving: Set[AccountId] = Set.empty
    private var shown: Set[AccountId] = Set.empty
    private var viewers: Map[RoomId, Sockets] = Map.empty
    // The mode a viewer read from the database; used while no live call snapshot exists.
    private var storedModes: Map[RoomId, CallMode] = Map.empty
    private var calls: Map[RoomId, LiveCall] = Map.empty

    val behavior: Behavior[Command] =
      Behaviors.receiveMessage { command =>
        command match
          case Attach(accountId, connection) => attach(accountId, connection)
          case Detach(accountId, connection) => drop(accountId, connection)
          case Dropped(accountId, connection) => drop(accountId, connection)
          case View(roomId, accountId, connection, storedMode) => view(roomId, accountId, connection, storedMode)
          case Unview(roomId, accountId, connection) => unview(roomId, accountId, connection)
          case Ring(opening) => ring(opening)
          case changed: CallChanged => callChanged(changed)
          case CallEnded(roomId, callId, memberIds) => callEnded(roomId, callId, memberIds)
          case ToAccounts(accountIds, frame) => sendTo(socketsOf(accountIds), frame)
          case ToViewers(roomId, frame) => sendTo(viewersOf(roomId), frame)
          case GraceOver(accountId) => graceOver(accountId)
          case PresenceAnswered(answer) => presenceAnswered(answer)
          case PresenceChanged(shift) => presenceChanged(shift)
        Behaviors.same
      }

    // The hub handles one message at a time, so the count cannot race between sockets.
    private def attach(accountId: AccountId, connection: ActorRef[ConnectionCommand]): Unit =
      if sockets.getOrElse(accountId, Set.empty).size >= RoomSocket.MaxSocketsPerAccount then
        connection ! ConnectionCommand.TooManySockets
      else
        val isFirst = !sockets.contains(accountId)
        context.watchWith(connection, Dropped(accountId, connection))
        sockets = add(sockets, accountId, connection)
        if isFirst then arrived(accountId)

    // Detach and the watch signal both report a closed socket; only the first one counts.
    private def drop(accountId: AccountId, connection: ActorRef[ConnectionCommand]): Unit =
      val wasAttached = sockets.get(accountId).exists(_.contains(connection))
      sockets = remove(sockets, accountId, connection)
      if wasAttached && !sockets.contains(accountId) then startGrace(accountId)
      val viewed = viewers.collect { case (roomId, room) if room.get(accountId).exists(_.contains(connection)) => roomId }
      viewed.foreach(roomId => unview(roomId, accountId, connection))

    private def arrived(accountId: AccountId): Unit =
      if leaving.contains(accountId) then
        leaving -= accountId
        timers.cancel(GraceKey(accountId))
      else reportPresence(accountId, isConnected = true)

    private def startGrace(accountId: AccountId): Unit =
      leaving += accountId
      timers.startSingleTimer(GraceKey(accountId), GraceOver(accountId), presence.disconnectGrace)

    private def graceOver(accountId: AccountId): Unit =
      if leaving.contains(accountId) then
        leaving -= accountId
        reportPresence(accountId, isConnected = false)

    private def reportPresence(accountId: AccountId, isConnected: Boolean): Unit =
      context.pipeToSelf(presence.feed.shifted(accountId, isConnected))(PresenceAnswered.apply)

    private def presenceAnswered(answer: Try[PresenceShift]): Unit =
      answer match
        case Success(shift) => presenceChanged(shift)
        case Failure(cause) => context.log.warn("Presence update failed: {}", cause.toString)

    private def presenceChanged(shift: PresenceShift): Unit =
      shift.notice.foreach(notice => sendTo(socketsOf(notice.recipients), notice.frame))
      val accountId = shift.accountId
      if shift.isShown != shown.contains(accountId) then
        shown = if shift.isShown then shown + accountId else shown - accountId
        viewers.collect { case (roomId, room) if room.contains(accountId) => roomId }.foreach(publishRoster)

    private def view(
      roomId: RoomId,
      accountId: AccountId,
      connection: ActorRef[ConnectionCommand],
      storedMode: CallMode,
    ): Unit =
      if !viewers.contains(roomId) then storedModes = storedModes.updated(roomId, storedMode)
      viewers = viewers.updated(roomId, add(viewers.getOrElse(roomId, Map.empty), accountId, connection))
      publishRoster(roomId)
      calls.get(roomId).foreach { call =>
        connection ! ConnectionCommand.Deliver(SocketJson.call(roomId, call.callId, call.mode, call.participants))
      }

    private def unview(roomId: RoomId, accountId: AccountId, connection: ActorRef[ConnectionCommand]): Unit =
      viewers.get(roomId).foreach { room =>
        val remaining = remove(room, accountId, connection)
        if remaining.isEmpty then
          viewers = viewers.removed(roomId)
          storedModes = storedModes.removed(roomId)
        else
          viewers = viewers.updated(roomId, remaining)
          publishRoster(roomId)
      }

    // Every other member is rung on every open socket; the starter is not rung.
    private def ring(opening: CallOpening): Unit =
      val others = opening.memberIds.filterNot(_ == opening.starterId)
      sendTo(socketsOf(others), SocketJson.ring(opening.roomId, opening.callId, opening.mode, opening.starterId))

    private def callChanged(changed: CallChanged): Unit =
      val roomId = changed.roomId
      val previousMode = modeOf(roomId)
      calls = calls.updated(roomId, LiveCall(changed.callId, changed.mode, changed.participants))
      val frame = SocketJson.call(roomId, changed.callId, changed.mode, changed.participants)
      sendTo(socketsOf(changed.memberIds) ++ viewersOf(roomId), frame)
      if previousMode != changed.mode then publishRoster(roomId)

    // The end of an old call can arrive after a new call in the same room was
    // announced; it must not wipe out the new call's snapshot.
    private def callEnded(roomId: RoomId, callId: String, memberIds: Vector[AccountId]): Unit =
      if calls.get(roomId).forall(_.callId == callId) then
        calls = calls.removed(roomId)
        if viewers.contains(roomId) then storedModes = storedModes.updated(roomId, CallMode.Idle)
        sendTo(socketsOf(memberIds) ++ viewersOf(roomId), SocketJson.callEnded(roomId, callId))
        publishRoster(roomId)

    private def publishRoster(roomId: RoomId): Unit =
      viewers.get(roomId).foreach { room =>
        val accounts = room.keys.filter(shown.contains).toVector.sortBy(_.text)
        sendTo(room.values.flatten.toSet, SocketJson.roster(roomId, accounts, modeOf(roomId)))
      }

    private def modeOf(roomId: RoomId): CallMode =
      calls.get(roomId).map(_.mode).orElse(storedModes.get(roomId)).getOrElse(CallMode.Idle)

    private def viewersOf(roomId: RoomId): Set[ActorRef[ConnectionCommand]] =
      viewers.get(roomId).map(_.values.flatten.toSet).getOrElse(Set.empty)

    private def socketsOf(accountIds: Vector[AccountId]): Set[ActorRef[ConnectionCommand]] =
      accountIds.iterator.flatMap(accountId => sockets.getOrElse(accountId, Set.empty)).toSet

    private def sendTo(connections: Set[ActorRef[ConnectionCommand]], frame: String): Unit =
      val delivery = ConnectionCommand.Deliver(frame)
      connections.foreach(_ ! delivery)

    private def add(map: Sockets, accountId: AccountId, connection: ActorRef[ConnectionCommand]): Sockets =
      map.updated(accountId, map.getOrElse(accountId, Set.empty) + connection)

    private def remove(map: Sockets, accountId: AccountId, connection: ActorRef[ConnectionCommand]): Sockets =
      map.get(accountId) match
        case None => map
        case Some(known) =>
          val remaining = known - connection
          if remaining.isEmpty then map.removed(accountId) else map.updated(accountId, remaining)
