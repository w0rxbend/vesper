package com.worxbend.vesper.call

import java.util.UUID

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.RoomId

import livekit.LivekitWebhook.WebhookEvent

import scala.util.Try

/** Turns a verified LiveKit webhook into the presence event it carries, if any. */
object WebhookEvents:
  /**
   * Only three events matter. The LiveKit room name is the Vesper room id and the
   * participant identity is the account id; anything that is not a UUID was not
   * created by this server and is ignored.
   */
  def presence(event: WebhookEvent): Option[PresenceEvent] =
    roomId(event).flatMap { room =>
      event.getEvent match
        case "participant_joined" =>
          participant(event).map((identity, sid) => PresenceEvent.ParticipantJoined(room, identity, sid))
        case "participant_left" =>
          participant(event).map((identity, sid) => PresenceEvent.ParticipantLeft(room, identity, sid))
        case "room_finished" => Some(PresenceEvent.RoomFinished(room))
        case _ => None
    }

  private def roomId(event: WebhookEvent): Option[RoomId] =
    if !event.hasRoom then None else uuid(event.getRoom.getName).map(RoomId.apply)

  private def participant(event: WebhookEvent): Option[(AccountId, String)] =
    if !event.hasParticipant || event.getParticipant.getSid.isEmpty then None
    else uuid(event.getParticipant.getIdentity).map(identity => (AccountId(identity), event.getParticipant.getSid))

  private def uuid(raw: String): Option[String] =
    Try(UUID.fromString(raw).toString).toOption.filter(_ == raw.toLowerCase(java.util.Locale.ROOT))
