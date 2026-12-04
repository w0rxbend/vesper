package com.worxbend.vesper.socket

import java.security.SecureRandom
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.actor.typed.ActorRef
import org.apache.pekko.actor.typed.Behavior
import org.apache.pekko.actor.typed.Props
import org.apache.pekko.actor.typed.scaladsl.Behaviors
import org.apache.pekko.actor.typed.scaladsl.adapter.ClassicActorSystemOps
import org.apache.pekko.stream.KillSwitches
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.scaladsl.Keep
import org.apache.pekko.stream.scaladsl.Sink
import org.apache.pekko.stream.scaladsl.Source

import com.worxbend.vesper.Store
import com.worxbend.vesper.TestKit
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountSearch
import com.worxbend.vesper.account.Sessions
import com.worxbend.vesper.call.Calls
import com.worxbend.vesper.call.JoinTokens
import com.worxbend.vesper.contact.Contacts
import com.worxbend.vesper.message.Messages
import com.worxbend.vesper.room.RoomId
import com.worxbend.vesper.room.Rooms

import scala.concurrent.Await
import scala.concurrent.ExecutionContext
import scala.concurrent.duration.DurationInt

/**
 * Drives one connection actor with a database executor the test runs by hand,
 * so a join's membership check can be held until after a later command.
 */
class ConnectionActorTests extends munit.FunSuite:
  private val Ada = AccountId("ada-account")
  private val Room = RoomId("6f1c2a52-3c1e-4c38-9a53-3e0f0d4e5b11")

  test("a leave that arrives before the join's membership check keeps the socket out of the room"):
    withConnection: (connection, database, hubCommands) =>
      connection ! ConnectionCommand.ClientText(s"""{"type":"join","roomId":"${Room.text}"}""")
      connection ! ConnectionCommand.ClientText(s"""{"type":"leave","roomId":"${Room.text}"}""")
      database.awaitQueued()
      database.runQueued()
      assertEquals(nextView(hubCommands), None)

  test("a join whose membership check passes makes the socket a viewer"):
    withConnection: (connection, database, hubCommands) =>
      connection ! ConnectionCommand.ClientText(s"""{"type":"join","roomId":"${Room.text}"}""")
      database.awaitQueued()
      database.runQueued()
      assert(nextView(hubCommands).exists(_.roomId == Room))

  private def nextView(hubCommands: LinkedBlockingQueue[RoomHub.Command]): Option[RoomHub.View] =
    val deadline = System.nanoTime() + 600L * 1000L * 1000L
    var found: Option[RoomHub.View] = None
    while found.isEmpty && System.nanoTime() < deadline do
      Option(hubCommands.poll(50, TimeUnit.MILLISECONDS)).foreach {
        case view: RoomHub.View => found = Some(view)
        case _ => ()
      }
    found

  private def withConnection(
    check: (ActorRef[ConnectionCommand], HeldExecutor, LinkedBlockingQueue[RoomHub.Command]) => Unit,
  ): Unit =
    val path = TestKit.tempDatabase()
    com.worxbend.vesper.App.listen(path, 0).stop()
    val store = Store.open(path, 1)
    val system = ActorSystem("connection-actor-tests")
    try
      val search = new AccountSearch(store)
      val rooms = new Rooms(store, search, new Contacts(store, search))
      seedMember(store, rooms)
      val hubCommands = new LinkedBlockingQueue[RoomHub.Command]
      val typed = new ClassicActorSystemOps(system)
      val hub = new RoomHub(typed.spawn(recorder(hubCommands), "hub", Props.empty))
      val database = new HeldExecutor
      val messages = new Messages(store, rooms, _ => ())
      val calls = new Calls(store, rooms, messages, new JoinTokens(None), "ws://127.0.0.1:7880", _ => ())
      val services =
        new SocketServices(hub, rooms, calls, new Sessions(store, new SecureRandom()), database, 1.hour)
      val connection = typed.spawn(ConnectionActor(SocketOwner(Ada, "unused-token"), services, outbound(system)), "socket", Props.empty)
      check(connection, database, hubCommands)
    finally
      system.terminate()
      Await.result(system.whenTerminated, 10.seconds)
      store.close()

  private def seedMember(store: Store, rooms: Rooms): Unit =
    store.transact { sql =>
      sql.update(
        "INSERT INTO accounts(id, email, password_hash, handle, display_name) VALUES (?, 'ada@example.com', 'unused', 'ada', 'Ada')",
        statement => statement.setString(1, Ada.text),
      )
    }
    rooms.createGroup(Ada, "Night Watch", Room)
    ()

  private def outbound(system: ActorSystem): Outbound =
    val ((queue, switch), _) = Source
      .queue[String](8)
      .viaMat(KillSwitches.single)(Keep.both)
      .toMat(Sink.ignore)(Keep.both)
      .run()(using Materializer(system))
    new Outbound(queue, switch)

  private def recorder(commands: LinkedBlockingQueue[RoomHub.Command]): Behavior[RoomHub.Command] =
    Behaviors.receiveMessage { command =>
      commands.put(command)
      Behaviors.same
    }

  /** An executor that only queues work until the test runs it. */
  private final class HeldExecutor extends ExecutionContext:
    private val queued = new ConcurrentLinkedQueue[Runnable]

    override def execute(runnable: Runnable): Unit =
      queued.add(runnable)
      ()

    override def reportFailure(cause: Throwable): Unit = throw cause

    def awaitQueued(): Unit =
      val deadline = System.nanoTime() + 5L * 1000L * 1000L * 1000L
      while queued.isEmpty do
        if System.nanoTime() > deadline then throw AssertionError("no database work was queued")
        Thread.sleep(5)

    def runQueued(): Unit =
      Iterator.continually(queued.poll()).takeWhile(_ != null).foreach(_.run())
