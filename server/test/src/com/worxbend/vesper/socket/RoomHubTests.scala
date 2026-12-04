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
import scala.concurrent.duration.DurationInt

class RoomHubTests extends munit.FunSuite:
  private val Ada = AccountId("ada")
  private val Bea = AccountId("bea")
  private val Room = RoomId("room-1")

  test("a late end of an old call does not end the new call in the same room"):
    val system = ActorSystem("room-hub-tests")
    try
      val frames = new LinkedBlockingQueue[ujson.Value]
      val hub = new RoomHub(new ClassicActorSystemOps(system).spawn(RoomHub(), "hub", Props.empty))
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
