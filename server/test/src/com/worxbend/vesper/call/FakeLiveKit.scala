package com.worxbend.vesper.call

import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer

import io.livekit.server.AccessToken
import livekit.LivekitModels.ParticipantInfo
import livekit.LivekitModels.Room
import livekit.LivekitRoom.ListParticipantsRequest
import livekit.LivekitRoom.ListParticipantsResponse
import livekit.LivekitRoom.ListRoomsRequest
import livekit.LivekitRoom.ListRoomsResponse

import scala.jdk.CollectionConverters.*

/**
 * A stand-in for LiveKit's RoomService (Twirp over protobuf). Tests set which
 * rooms exist and who is in them; `listRoomsCalls` counts how often the server asked.
 */
final class FakeLiveKit extends AutoCloseable:
  private val rooms = new ConcurrentHashMap[String, Vector[(String, String)]]
  val listRoomsCalls: AtomicInteger = new AtomicInteger
  /** Real LiveKit updates num_participants in listRooms a few seconds after a join; true reports 0. */
  @volatile var lagParticipantCount: Boolean = false
  private val server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0)

  server.createContext("/twirp/livekit.RoomService/ListRooms", exchange => listRooms(exchange))
  server.createContext("/twirp/livekit.RoomService/ListParticipants", exchange => listParticipants(exchange))
  server.start()

  def url: String = s"http://127.0.0.1:${server.getAddress.getPort}"

  /** The room exists in LiveKit with these (identity, sid) participants. */
  def occupy(roomId: String, participants: (String, String)*): Unit =
    rooms.put(roomId, participants.toVector)
    ()

  def vacate(roomId: String): Unit =
    rooms.remove(roomId)
    ()

  def close(): Unit = server.stop(0)

  private def listRooms(exchange: HttpExchange): Unit =
    listRoomsCalls.incrementAndGet()
    val asked = ListRoomsRequest.parseFrom(exchange.getRequestBody.readAllBytes()).getNamesList.asScala.toSet
    val answer = ListRoomsResponse.newBuilder()
    rooms.asScala.filter((name, _) => asked.contains(name)).foreach { (name, people) =>
      answer.addRooms(Room.newBuilder().setName(name).setSid("RM_" + name.take(8)).setNumParticipants(if lagParticipantCount then 0 else people.size))
    }
    reply(exchange, answer.build().toByteArray)

  private def listParticipants(exchange: HttpExchange): Unit =
    val room = ListParticipantsRequest.parseFrom(exchange.getRequestBody.readAllBytes()).getRoom
    val answer = ListParticipantsResponse.newBuilder()
    Option(rooms.get(room)).getOrElse(Vector.empty).foreach { (identity, sid) =>
      answer.addParticipants(
        ParticipantInfo.newBuilder().setIdentity(identity).setSid(sid).setState(ParticipantInfo.State.ACTIVE),
      )
    }
    reply(exchange, answer.build().toByteArray)

  private def reply(exchange: HttpExchange, bytes: Array[Byte]): Unit =
    exchange.getResponseHeaders.add("content-type", "application/protobuf")
    exchange.sendResponseHeaders(200, bytes.length.toLong)
    exchange.getResponseBody.write(bytes)
    exchange.close()

/** Builds LiveKit webhook bodies and their signed Authorization header. */
object Webhooks:
  def joined(roomId: String, identity: String, sid: String): String =
    participantEvent("participant_joined", roomId, identity, sid)

  def left(roomId: String, identity: String, sid: String): String =
    participantEvent("participant_left", roomId, identity, sid)

  def finished(roomId: String): String =
    ujson.Obj("event" -> "room_finished", "id" -> eventId(), "room" -> ujson.Obj("name" -> roomId)).render()

  /** The Authorization header LiveKit would send: a JWT with the body's sha256, signed by `secret`. */
  def signature(body: String, apiKey: String, secret: String): String =
    val token = new AccessToken(apiKey, secret)
    token.setSha256(sha256(body))
    token.toJwt

  private def participantEvent(event: String, roomId: String, identity: String, sid: String): String =
    ujson
      .Obj(
        "event" -> event,
        "id" -> eventId(),
        "room" -> ujson.Obj("name" -> roomId),
        "participant" -> ujson.Obj("identity" -> identity, "sid" -> sid),
      )
      .render()

  private def sha256(body: String): String =
    Base64.getEncoder.encodeToString(MessageDigest.getInstance("SHA-256").digest(body.getBytes(StandardCharsets.UTF_8)))

  private def eventId(): String = "EV_" + java.util.UUID.randomUUID().toString.take(8)
