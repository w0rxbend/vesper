package com.worxbend.vesper.socket

import java.time.Instant

import org.apache.pekko.NotUsed
import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.actor.typed.ActorRef
import org.apache.pekko.actor.typed.Props
import org.apache.pekko.actor.typed.scaladsl.adapter.ClassicActorSystemOps
import org.apache.pekko.http.scaladsl.model.ws.BinaryMessage
import org.apache.pekko.http.scaladsl.model.ws.Message as SocketMessage
import org.apache.pekko.http.scaladsl.model.ws.TextMessage
import org.apache.pekko.http.scaladsl.server.Directive0
import org.apache.pekko.http.scaladsl.server.Directives.*
import org.apache.pekko.http.scaladsl.server.Route
import org.apache.pekko.stream.KillSwitches
import org.apache.pekko.stream.Materializer
import org.apache.pekko.stream.StreamLimitReachedException
import org.apache.pekko.stream.scaladsl.Flow
import org.apache.pekko.stream.scaladsl.Keep
import org.apache.pekko.stream.scaladsl.Sink
import org.apache.pekko.stream.scaladsl.Source
import org.apache.pekko.util.ByteString

import com.worxbend.vesper.http.ApiSupport

import scala.concurrent.ExecutionContext
import scala.concurrent.Future
import scala.concurrent.duration.DurationInt
import scala.concurrent.duration.FiniteDuration

/**
 * GET /ws: the room socket. Requires an allowed Origin and a live session.
 *
 * Inbound frames pass three limits inside the stream, before anything reaches
 * the connection actor: a 16 KiB size cap per frame, a cap of 30 frames per
 * 10 seconds, and binary frames are reported as invalid. Once a limit trips the
 * actor sends one closing frame and closes the socket; any further inbound
 * frames are dropped in the stream, so a flooding client cannot grow the
 * actor's mailbox.
 */
final class RoomSocket(
  api: ApiSupport,
  services: SocketServices,
  originCheck: Directive0,
)(using system: ActorSystem):
  private given ExecutionContext = system.dispatcher
  private given Materializer = Materializer(system)

  def route: Route =
    path("ws"):
      get:
        originCheck:
          optionalCookie(api.cookie.name):
            case None => complete(ApiSupport.unauthenticated)
            case Some(pair) =>
              onSuccess(api.onDatabase(services.sessions.account(pair.value, Instant.now().toEpochMilli))):
                case Left(_) => complete(ApiSupport.unauthenticated)
                case Right(account) => handleWebSocketMessages(open(SocketOwner(account.id, pair.value)))

  // The actor is spawned when the socket stream starts, not when the route runs, so a
  // request that never becomes a running socket leaves no actor behind.
  private def open(owner: SocketOwner): Flow[SocketMessage, SocketMessage, NotUsed] =
    Flow
      .fromMaterializer { (_, _) =>
        val ((queue, switch), outbound) =
          Source.queue[String](RoomSocket.OutboundCapacity).viaMat(KillSwitches.single)(Keep.both).preMaterialize()
        val connection = spawnConnection(owner, new Outbound(queue, switch))
        Flow.fromSinkAndSourceCoupled(inbound(connection), outbound.map(TextMessage(_)))
      }
      .mapMaterializedValue(_ => NotUsed)

  private def spawnConnection(owner: SocketOwner, outbound: Outbound): ActorRef[ConnectionCommand] =
    new ClassicActorSystemOps(system).spawnAnonymous(ConnectionActor(owner, services, outbound), Props.empty)

  private def inbound(connection: ActorRef[ConnectionCommand]): Sink[SocketMessage, NotUsed] =
    Flow[SocketMessage]
      .mapAsync(1)(readFrame)
      .statefulMap(() => RateWindow.empty)(
        (window, frame) => window.admit(frame, System.nanoTime()),
        _ => None,
      )
      .collect { case Some(command) => command }
      .to(Sink.foreach[ConnectionCommand](connection ! _).mapMaterializedValue { done =>
        done.onComplete(_ => connection ! ConnectionCommand.Disconnected)
        NotUsed
      })

  // Streamed frames are read with a byte cap; the rest of an oversized frame is never buffered.
  private def readFrame(message: SocketMessage): Future[ConnectionCommand] =
    message match
      case TextMessage.Strict(text) =>
        Future.successful(
          if tooLarge(text) then ConnectionCommand.FrameTooLarge else ConnectionCommand.ClientText(text),
        )
      case TextMessage.Streamed(chunks) =>
        chunks
          .map(ByteString(_))
          .limitWeighted(RoomSocket.MaxFrameBytes.toLong)(_.length.toLong)
          .runFold(ByteString.empty)(_ ++ _)
          .map(bytes => ConnectionCommand.ClientText(bytes.utf8String))
          .recover { case _: StreamLimitReachedException => ConnectionCommand.FrameTooLarge }
      case binary: BinaryMessage =>
        binary.dataStream.runWith(Sink.ignore).map(_ => ConnectionCommand.BinaryFrame)

  // A UTF-8 char takes at most 3 bytes per UTF-16 unit, so short frames skip the encoding.
  private def tooLarge(text: String): Boolean =
    text.length * 3 > RoomSocket.MaxFrameBytes &&
      text.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > RoomSocket.MaxFrameBytes

/**
 * Sliding-window command counter for one socket. After the first limit breach
 * (rate or size) it emits that one closing command and then drops everything.
 */
private final case class RateWindow(stamps: Vector[Long], tripped: Boolean):
  def admit(frame: ConnectionCommand, nowNanos: Long): (RateWindow, Option[ConnectionCommand]) =
    if tripped then (this, None)
    else if frame == ConnectionCommand.FrameTooLarge then (copy(tripped = true), Some(frame))
    else
      val recent = stamps.dropWhile(_ <= nowNanos - RoomSocket.RateWindow.toNanos) :+ nowNanos
      if recent.length > RoomSocket.MaxCommandsPerWindow then (RateWindow(Vector.empty, tripped = true), Some(ConnectionCommand.RateLimited))
      else (RateWindow(recent, tripped = false), Some(frame))

private object RateWindow:
  val empty: RateWindow = RateWindow(Vector.empty, tripped = false)

object RoomSocket:
  val MaxFrameBytes: Int = 16 * 1024
  val MaxCommandsPerWindow: Int = 30
  val RateWindow: FiniteDuration = 10.seconds
  val OutboundCapacity: Int = 64
  /** Sockets one account may hold open at once (tabs and devices together). */
  val MaxSocketsPerAccount: Int = 8
