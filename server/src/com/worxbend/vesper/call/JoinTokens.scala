package com.worxbend.vesper.call

import java.util.concurrent.TimeUnit

import com.worxbend.vesper.LiveKitCredentials
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.room.RoomId

import io.livekit.server.AccessToken
import io.livekit.server.CanPublish
import io.livekit.server.CanPublishData
import io.livekit.server.CanPublishSources
import io.livekit.server.CanSubscribe
import io.livekit.server.RoomJoin
import io.livekit.server.RoomName
import io.livekit.server.VideoGrant

/**
 * Signs LiveKit join tokens. The token is the whole of what a member needs to
 * enter the LiveKit room, so it carries the least that a call needs: join this
 * one room, publish microphone, camera and screen share, subscribe, and send
 * data messages. It never grants room admin, room create, or metadata updates.
 */
final class JoinTokens(credentials: Option[LiveKitCredentials]):
  def available: Boolean = credentials.isDefined

  /** A signed token, or None when no credentials are configured. */
  def mint(member: AccountCard, roomId: RoomId): Option[String] =
    credentials.map { keys =>
      val token = new AccessToken(keys.apiKey, keys.apiSecret)
      token.setIdentity(member.id.text)
      token.setName(member.displayName)
      token.setTtl(JoinTokens.LifetimeMillis)
      token.addGrants(JoinTokens.grants(roomId)*)
      token.toJwt()
    }

object JoinTokens:
  val LifetimeMillis: Long = TimeUnit.MINUTES.toMillis(10L)

  /** Track sources a member may publish, by LiveKit source name. */
  val PublishSources: List[String] = List("microphone", "camera", "screen_share", "screen_share_audio")

  private def grants(roomId: RoomId): Seq[VideoGrant] =
    Seq(
      new RoomJoin(true),
      new RoomName(roomId.text),
      new CanPublish(true),
      new CanSubscribe(true),
      new CanPublishData(true),
      new CanPublishSources(java.util.List.of(PublishSources*)),
    )
