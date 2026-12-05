package com.worxbend.vesper.call

import java.io.IOException
import java.util.concurrent.TimeUnit

import com.worxbend.vesper.LiveKitCredentials
import com.worxbend.vesper.room.RoomId

import io.livekit.server.RoomServiceClient
import io.livekit.server.okhttp.OkHttpFactory
import livekit.LivekitModels.ParticipantInfo

import scala.jdk.CollectionConverters.*

/** One participant LiveKit reports in a room. `sid` is unique per connection. */
final case class Occupant(identity: String, sid: String)

/**
 * What LiveKit says about rooms, as far as reconcile needs it.
 *
 * `occupants` returns, for each asked room that LiveKit has, the participants
 * still connected. A room missing from the map does not exist in LiveKit.
 * `Left` means LiveKit could not be asked (down, wrong URL, bad credentials, bad
 * answer); callers must treat that as "unknown", never as "empty".
 */
trait LiveKitRooms:
  def occupants(roomIds: Set[RoomId]): Either[String, Map[RoomId, Vector[Occupant]]]

object LiveKitRooms:
  /** Used when no API key and secret are configured: LiveKit can never be asked. */
  val Unconfigured: LiveKitRooms = _ => Left("LiveKit API credentials are not set.")

  def apply(apiUrl: String, credentials: Option[LiveKitCredentials]): LiveKitRooms =
    credentials match
      case Some(keys) => new RoomServiceRooms(apiUrl, keys)
      case None => Unconfigured

/** Blocking RoomService client with short timeouts. Run it on the LiveKit dispatcher. */
private final class RoomServiceRooms(apiUrl: String, keys: LiveKitCredentials) extends LiveKitRooms:
  private val client: RoomServiceClient =
    RoomServiceClient.createClient(
      apiUrl,
      keys.apiKey,
      keys.apiSecret,
      new OkHttpFactory(
        false,
        builder =>
          builder
            .connectTimeout(2L, TimeUnit.SECONDS)
            .readTimeout(3L, TimeUnit.SECONDS)
            .callTimeout(5L, TimeUnit.SECONDS)
          (),
      ),
    )

  def occupants(roomIds: Set[RoomId]): Either[String, Map[RoomId, Vector[Occupant]]] =
    // An empty name list would make listRooms return every room on the server.
    if roomIds.isEmpty then Right(Map.empty)
    else
      // Any failure to get a clean answer (network, HTTP status, decoding) means
      // "LiveKit state unknown". Treating it as "no participants" would end live calls.
      try listOccupied(roomIds)
      catch
        case failure: IOException => Left("LiveKit unreachable: " + failure.getMessage)
        case failure: RuntimeException => Left("LiveKit answer unusable: " + failure.getMessage)

  private def listOccupied(roomIds: Set[RoomId]): Either[String, Map[RoomId, Vector[Occupant]]] =
    val response = client.listRooms(roomIds.toList.map(_.text).asJava).execute()
    if !response.isSuccessful then Left("LiveKit listRooms returned HTTP " + response.code())
    else
      val rooms = Option(response.body()).map(_.asScala.toVector).getOrElse(Vector.empty)
      // listRooms' num_participants lags real joins by seconds, so a zero there is not
      // proof the room is empty; listParticipants reads the room's live participant set.
      val answered = rooms.map(room => participants(room.getName).map(found => RoomId(room.getName) -> found))
      answered.collectFirst { case Left(reason) => reason } match
        case Some(reason) => Left(reason)
        case None => Right(answered.collect { case Right(entry) => entry }.toMap)

  private def participants(roomName: String): Either[String, Vector[Occupant]] =
    val response = client.listParticipants(roomName).execute()
    if !response.isSuccessful then Left("LiveKit listParticipants returned HTTP " + response.code())
    else
      val listed = Option(response.body()).map(_.asScala.toVector).getOrElse(Vector.empty)
      Right(
        listed
          .filter(_.getState != ParticipantInfo.State.DISCONNECTED)
          .map(info => Occupant(info.getIdentity, info.getSid)),
      )
