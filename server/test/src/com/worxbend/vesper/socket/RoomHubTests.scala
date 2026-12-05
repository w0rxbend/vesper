package com.worxbend.vesper.socket

import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.actor.typed.Behavior
import org.apache.pekko.actor.typed.Props
import org.apache.pekko.actor.typed.scaladsl.Behaviors
import org.apache.pekko.actor.typed.scaladsl.adapter.ClassicActorSystemOps

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId

import scala.concurrent.Await
import scala.concurrent.Future
import scala.concurrent.duration.DurationInt

class RoomHubTests extends munit.FunSuite:
  private val Ada = AccountId("ada")
  private val Bea = AccountId("bea")
  private val Room = RoomId("room-1")
  private val NoPresence: PresenceFeed = (accountId, _) => Future.successful(PresenceShift(accountId, false, None))
  // Bea shows her status; Ada is invisible (or hides her status).
  private val OnlyBeaShown: PresenceFeed =
    (accountId, isConnected) => Future.successful(PresenceShift(accountId, isConnected && accountId == Bea, None))

  test("an account that is not shown never appears in another member's roster, until it is shown"):
    val system = ActorSystem("room-hub-roster-tests")
    try
      val typed = new ClassicActorSystemOps(system)
      val beaFrames = new LinkedBlockingQueue[ujson.Value]
      val hub = new RoomHub(typed.spawn(RoomHub(1.second, OnlyBeaShown), "hub", Props.empty))
      val beaSocket = typed.spawn(recorder(beaFrames), "bea-socket", Props.empty)
      val adaSocket = typed.spawn(recorder(new LinkedBlockingQueue[ujson.Value]), "ada-socket", Props.empty)
      hub.attach(Bea, beaSocket)
      hub.attach(Ada, adaSocket)
      hub.view(Room, Bea, beaSocket, CallMode.Idle)
      hub.view(Room, Ada, adaSocket, CallMode.Idle)
      val rosters = framesWithin(beaFrames, 500).filter(_("type").str == "roster").map(rosterIds)
      assert(rosters.nonEmpty, "Bea got no roster")
      assert(rosters.forall(ids => !ids.contains(Ada.text)), s"Ada leaked into a roster: $rosters")
      assertEquals(rosters.last, Vector(Bea.text))
      hub.presenceShifted(PresenceShift(Ada, isShown = true, notice = None))
      assertEquals(rosterIds(next(beaFrames)), Vector(Ada.text, Bea.text))
      hub.presenceShifted(PresenceShift(Ada, isShown = false, notice = None))
      assertEquals(rosterIds(next(beaFrames)), Vector(Bea.text))
    finally
      system.terminate()
      Await.result(system.whenTerminated, 10.seconds)
      ()

  test("a late end of an old call does not end the new call in the same room"):
    val system = ActorSystem("room-hub-tests")
    try
      val frames = new LinkedBlockingQueue[ujson.Value]
      val hub = new RoomHub(new ClassicActorSystemOps(system).spawn(RoomHub(1.second, NoPresence), "hub", Props.empty))
      val socket = new ClassicActorSystemOps(system).spawn(recorder(frames), "socket", Props.empty)
      hub.attach(Bea, socket)
      hub.callChanged(Room, "new-call", CallMode.Voice, Vector(Ada), Vector(Ada, Bea))
      hub.callEnded(Room, "old-call", Vector(Ada, Bea))
      hub.callEnded(Room, "new-call", Vector(Ada, Bea))
      val first = next(frames)
      assertEquals(first("type").str, "call")
      assertEquals(first("callId").str, "new-call")
      val second = next(frames)
      assertEquals(second("type").str, "callEnded")
      assertEquals(second("callId").str, "new-call")
      assertEquals(Option(frames.poll(300, TimeUnit.MILLISECONDS)), None)
    finally
      system.terminate()
      Await.result(system.whenTerminated, 10.seconds)
      ()

  private def recorder(frames: LinkedBlockingQueue[ujson.Value]): Behavior[ConnectionCommand] =
    Behaviors.receiveMessage {
      case ConnectionCommand.Deliver(frame) =>
        frames.put(ujson.read(frame))
        Behaviors.same
      case _ => Behaviors.same
    }

  private def next(frames: LinkedBlockingQueue[ujson.Value]): ujson.Value =
    Option(frames.poll(5, TimeUnit.SECONDS)).getOrElse(throw AssertionError("timed out waiting for a frame"))

  private def framesWithin(frames: LinkedBlockingQueue[ujson.Value], millis: Long): Vector[ujson.Value] =
    Iterator.continually(Option(frames.poll(millis, TimeUnit.MILLISECONDS))).takeWhile(_.isDefined).flatten.toVector

  private def rosterIds(frame: ujson.Value): Vector[String] =
    frame("accounts").arr.map(_.str).toVector
