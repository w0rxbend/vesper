package com.worxbend.vesper.call

import org.apache.pekko.actor.typed.Behavior
import org.apache.pekko.actor.typed.scaladsl.ActorContext
import org.apache.pekko.actor.typed.scaladsl.Behaviors
import org.apache.pekko.actor.typed.scaladsl.TimerScheduler

import com.worxbend.vesper.CallTiming
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.Rooms

import scala.concurrent.ExecutionContext
import scala.concurrent.Future
import scala.concurrent.duration.DurationInt
import scala.concurrent.duration.FiniteDuration
import scala.util.Failure
import scala.util.Success
import scala.util.Try

/** A LiveKit webhook event that matters for presence, already verified and parsed. */
enum PresenceEvent:
  case ParticipantJoined(roomId: RoomId, identity: AccountId, sid: String)
  case ParticipantLeft(roomId: RoomId, identity: AccountId, sid: String)
  case RoomFinished(roomId: RoomId)

/**
 * Where presence changes go: the room hub pushes them to sockets. Every notice
 * names its call (the call_started message id), so a late end of an old call can
 * be told apart from the new call that replaced it in the same room.
 */
trait CallNotices:
  def callChanged(
    roomId: RoomId,
    callId: String,
    mode: CallMode,
    participants: Vector[AccountId],
    memberIds: Vector[AccountId],
  ): Unit
  def callEnded(roomId: RoomId, callId: String, memberIds: Vector[AccountId]): Unit

/** The collaborators CallPresence needs, grouped so its constructor stays small. */
final class PresenceDeps(
  val calls: Calls,
  val rooms: Rooms,
  val liveKit: LiveKitRooms,
  val notices: CallNotices,
  val roster: CallRoster,
  val timing: CallTiming,
  val database: ExecutionContext,
  val liveKitPool: ExecutionContext,
)

/**
 * Owns who is in each live call and decides when a call ends.
 *
 * The database says a call is up; LiveKit says who is in it. This actor joins
 * the two. Webhooks move participants in and out. A call ends when the last
 * participant leaves, when LiveKit finishes a room someone was in, when nobody
 * joined within the ring timeout, or when reconcile finds LiveKit has nobody.
 * Anything that would end a call on missing information first asks LiveKit, and
 * an unreachable LiveKit ends nothing.
 *
 * The actor never touches JDBC or the network itself. Database and RoomService
 * calls run as Futures on their own pools and report back as messages.
 */
object CallPresence:
  sealed trait Command

  /** A call was opened and its call_started row committed. */
  final case class Opened(opening: CallOpening) extends Command

  /** A verified webhook event. */
  final case class Observed(event: PresenceEvent) extends Command

  private case object Load extends Command
  private final case class Loaded(found: Vector[LiveCall]) extends Command
  private case object ReconcileAll extends Command
  private final case class RingExpired(roomId: RoomId, callId: String) extends Command
  private final case class Answered(question: Question, answer: Either[String, Map[RoomId, Vector[Occupant]]])
      extends Command
  private final case class MemberChecked(joined: PresenceEvent.ParticipantJoined, member: Try[Boolean]) extends Command
  private case object EndSettled extends Command
  private final case class EndFailed(roomId: RoomId, call: Tracked, cause: Throwable) extends Command
  private final case class LoadFailed(cause: Throwable) extends Command

  def apply(deps: PresenceDeps): Behavior[Command] =
    Behaviors.withTimers { timers =>
      Behaviors.setup { context =>
        context.self ! Load
        new Presence(deps, context, timers).behavior
      }
    }

  /** Which calls a LiveKit query asked about, when, and whether it is the periodic sweep. */
  private final case class Question(asked: Map[RoomId, String], askedAt: Long, periodic: Boolean)

  /**
   * One live call. `participants` maps identity to LiveKit participant sid; the
   * sid tells a stale `participant_left` from an earlier connection apart from
   * the current one. `departed` remembers recently left sids so a late
   * `participant_joined` for them is ignored. `changedAt` is when a webhook last
   * changed the call; reconcile answers asked before that are discarded.
   */
  private final case class Tracked(
    callId: String,
    mode: CallMode,
    startedAt: Long,
    memberIds: Set[AccountId],
    participants: Map[AccountId, String],
    departed: Vector[String],
    everJoined: Boolean,
    changedAt: Long,
  ):
    def roster: Vector[AccountId] = participants.keys.toVector.sortBy(_.text)

  private val DepartedMemory: Int = 64
  private val LoadRetry: FiniteDuration = 5.seconds

  private final class Presence(deps: PresenceDeps, context: ActorContext[Command], timers: TimerScheduler[Command]):
    private var live: Map[RoomId, Tracked] = Map.empty
    private var sweepInFlight: Boolean = false
    private val log = context.log

    val behavior: Behavior[Command] =
      Behaviors.receiveMessage { command =>
        command match
          case Opened(opening) => open(opening)
          case Observed(event) => observe(event)
          case MemberChecked(joined, member) => memberChecked(joined, member)
          case RingExpired(roomId, callId) => ringExpired(roomId, callId)
          case ReconcileAll => reconcileAll()
          case Answered(question, answer) => answered(question, answer)
          case Load => load()
          case Loaded(found) => loaded(found)
          case LoadFailed(cause) =>
            log.error("Loading live calls failed; retrying: {}", cause.toString)
            timers.startSingleTimer(Load, LoadRetry)
          case EndSettled => ()
          case EndFailed(roomId, call, cause) => endFailed(roomId, call, cause)
        Behaviors.same
      }

    private def open(opening: CallOpening): Unit =
      val call = Tracked(
        opening.callId,
        opening.mode,
        opening.startedAt,
        opening.memberIds.toSet,
        Map.empty,
        Vector.empty,
        everJoined = false,
        changedAt = now(),
      )
      live = live.updated(opening.roomId, call)
      publish(opening.roomId, call)
      armRing(opening.roomId, call, deps.timing.ringTimeout)

    private def observe(event: PresenceEvent): Unit =
      event match
        case joined: PresenceEvent.ParticipantJoined => participantJoined(joined)
        case PresenceEvent.ParticipantLeft(roomId, identity, sid) => participantLeft(roomId, identity, sid)
        case PresenceEvent.RoomFinished(roomId) => roomFinished(roomId)

    private def participantJoined(joined: PresenceEvent.ParticipantJoined): Unit =
      live.get(joined.roomId) match
        case None => log.info("Ignored participant_joined for room {} with no live call.", joined.roomId.text)
        case Some(call) if call.departed.contains(joined.sid) || call.participants.get(joined.identity).contains(joined.sid) =>
          () // A duplicate delivery, or a join that arrived after its own leave.
        case Some(call) if !call.memberIds.contains(joined.identity) =>
          // Members can be added while a call runs; check the database before ignoring the identity.
          val check = Future(deps.rooms.isMember(joined.identity, joined.roomId))(using deps.database)
          context.pipeToSelf(check)(outcome => MemberChecked(joined, outcome))
        case Some(call) =>
          val updated = call.copy(
            participants = call.participants.updated(joined.identity, joined.sid),
            everJoined = true,
            changedAt = now(),
          )
          live = live.updated(joined.roomId, updated)
          timers.cancel(ringKey(joined.roomId))
          publish(joined.roomId, updated)

    private def memberChecked(joined: PresenceEvent.ParticipantJoined, member: Try[Boolean]): Unit =
      member match
        case Success(true) =>
          live.get(joined.roomId).foreach { call =>
            live = live.updated(joined.roomId, call.copy(memberIds = call.memberIds + joined.identity))
            participantJoined(joined)
          }
        case Success(false) =>
          log.warn("Ignored LiveKit participant {} who is not a member of room {}.", joined.identity.text, joined.roomId.text)
        case Failure(cause) =>
          log.warn("Membership check for LiveKit participant {} failed: {}", joined.identity.text, cause.toString)

    private def participantLeft(roomId: RoomId, identity: AccountId, sid: String): Unit =
      live.get(roomId) match
        case None => log.info("Ignored participant_left for room {} with no live call.", roomId.text)
        case Some(call) =>
          val remembered = (call.departed :+ sid).takeRight(DepartedMemory)
          if !call.participants.get(identity).contains(sid) then
            // An older connection of this identity, or a leave seen before its join.
            live = live.updated(roomId, call.copy(departed = remembered))
          else
            val updated = call.copy(participants = call.participants - identity, departed = remembered, changedAt = now())
            if updated.participants.isEmpty then end(roomId, updated, "the last participant left")
            else
              live = live.updated(roomId, updated)
              publish(roomId, updated)

    private def roomFinished(roomId: RoomId): Unit =
      live.get(roomId) match
        case None => ()
        case Some(call) if call.everJoined => end(roomId, call, "LiveKit finished the room")
        case Some(_) =>
          // Nobody joined this call yet, so the finished room belongs to an earlier call.
          // The ring timeout still decides this one.
          log.info("Ignored room_finished for room {}; its current call has had no participant.", roomId.text)

    private def ringExpired(roomId: RoomId, callId: String): Unit =
      live.get(roomId) match
        case Some(call) if call.callId == callId && call.participants.isEmpty =>
          ask(Question(Map(roomId -> callId), now(), periodic = false))
        case _ => ()

    private def reconcileAll(): Unit =
      if !sweepInFlight && live.nonEmpty then
        sweepInFlight = true
        ask(Question(live.view.mapValues(_.callId).toMap, now(), periodic = true))

    private def ask(question: Question): Unit =
      val query = Future(deps.liveKit.occupants(question.asked.keySet))(using deps.liveKitPool)
      context.pipeToSelf(query) {
        case Success(answer) => Answered(question, answer)
        case Failure(cause) => Answered(question, Left(cause.toString))
      }

    private def answered(question: Question, answer: Either[String, Map[RoomId, Vector[Occupant]]]): Unit =
      if question.periodic then sweepInFlight = false
      answer match
        case Left(reason) if question.periodic =>
          // LiveKit state is unknown. Ending calls now could cut off people who are talking.
          log.warn("Call reconcile skipped, LiveKit could not be asked: {}", reason)
        case Left(reason) =>
          // The ring window passed with no participant_joined webhook. LiveKit could not
          // confirm or deny, and no webhook ever showed anyone in the call, so the ring
          // timeout rule applies. A call that someone joined is never ended here.
          log.warn("LiveKit could not be asked at ring timeout: {}", reason)
          question.asked.foreach { (roomId, callId) =>
            live.get(roomId) match
              case Some(call) if call.callId == callId && !call.everJoined && call.participants.isEmpty =>
                end(roomId, call, "nobody joined within the ring timeout")
              case _ => ()
          }
        case Right(found) =>
          question.asked.foreach { (roomId, callId) =>
            live.get(roomId) match
              case Some(call) if call.callId == callId && call.changedAt <= question.askedAt =>
                applyLiveKitView(roomId, call, found.get(roomId))
              case _ => () // The call ended, was replaced, or changed after the question was asked.
          }

    private def applyLiveKitView(roomId: RoomId, call: Tracked, occupants: Option[Vector[Occupant]]): Unit =
      val present = occupants.getOrElse(Vector.empty).collect {
        case occupant if call.memberIds.contains(AccountId(occupant.identity)) => AccountId(occupant.identity) -> occupant.sid
      }.toMap
      if present.nonEmpty then
        val updated = call.copy(participants = present, everJoined = true)
        live = live.updated(roomId, updated)
        timers.cancel(ringKey(roomId))
        if present != call.participants then publish(roomId, updated)
      else if now() - call.startedAt >= deps.timing.ringTimeout.toMillis then
        end(roomId, call, if occupants.isDefined then "LiveKit reports the room empty" else "LiveKit has no such room")
      else if call.participants.nonEmpty then
        // Everyone left inside the ring window and the webhooks were lost: wait out the window.
        val updated = call.copy(participants = Map.empty)
        live = live.updated(roomId, updated)
        publish(roomId, updated)
        armRing(roomId, updated, remainingRing(updated))

    private def end(roomId: RoomId, call: Tracked, reason: String): Unit =
      live = live.removed(roomId)
      timers.cancel(ringKey(roomId))
      deps.roster.clear(roomId)
      log.info("Ending call {} in room {}: {}.", call.callId, roomId.text, reason)
      val members = call.memberIds.toVector
      // Notify right after the commit so the callEnded frame follows the call_ended message.
      val ending = Future {
        val ended = deps.calls.end(roomId, call.callId)
        if ended.isDefined then deps.notices.callEnded(roomId, call.callId, members)
        ended
      }(using deps.database)
      context.pipeToSelf(ending) {
        case Success(_) => EndSettled
        case Failure(cause) => EndFailed(roomId, call, cause)
      }

    private def endFailed(roomId: RoomId, call: Tracked, cause: Throwable): Unit =
      log.error("Could not end call {} in room {}; reconcile will retry: {}", call.callId, roomId.text, cause.toString)
      if !live.contains(roomId) then live = live.updated(roomId, call)

    private def load(): Unit =
      context.pipeToSelf(Future(deps.calls.liveCalls())(using deps.database)) {
        case Success(found) => Loaded(found)
        case Failure(cause) => LoadFailed(cause)
      }

    private def loaded(found: Vector[LiveCall]): Unit =
      found.foreach { row =>
        if !live.contains(row.row.roomId) then
          // Who is in the call is unknown until LiveKit answers; reconcile fills it in.
          val call = Tracked(
            row.row.callId,
            row.row.mode,
            row.row.startedAt,
            row.memberIds.toSet,
            Map.empty,
            Vector.empty,
            everJoined = false,
            changedAt = 0L,
          )
          live = live.updated(row.row.roomId, call)
          deps.roster.publish(row.row.roomId, CallSnapshot(call.mode, Vector.empty))
      }
      if !timers.isTimerActive(SweepKey) then
        timers.startTimerWithFixedDelay(SweepKey, ReconcileAll, deps.timing.reconcileEvery)
      reconcileAll()

    private def publish(roomId: RoomId, call: Tracked): Unit =
      deps.roster.publish(roomId, CallSnapshot(call.mode, call.roster))
      deps.notices.callChanged(roomId, call.callId, call.mode, call.roster, call.memberIds.toVector)

    private def armRing(roomId: RoomId, call: Tracked, after: FiniteDuration): Unit =
      timers.startSingleTimer(ringKey(roomId), RingExpired(roomId, call.callId), after)

    private def remainingRing(call: Tracked): FiniteDuration =
      val left = call.startedAt + deps.timing.ringTimeout.toMillis - now()
      FiniteDuration(math.max(left, 0L), java.util.concurrent.TimeUnit.MILLISECONDS)

    private def ringKey(roomId: RoomId): String = "ring-" + roomId.text

    private def now(): Long = System.currentTimeMillis()

  private val SweepKey: String = "reconcile-sweep"
