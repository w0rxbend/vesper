package com.worxbend.vesper.call

import java.util.concurrent.ConcurrentHashMap

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.room.CallMode
import com.worxbend.vesper.room.RoomId

/** The live state of one call as the UI shows it. */
final case class CallSnapshot(mode: CallMode, participants: Vector[AccountId])

/**
 * A read-only view of call presence for HTTP routes.
 *
 * CallPresence is the only writer; it publishes a fresh immutable snapshot on
 * every change. Readers never wait on the actor and never see a half-updated
 * value, which keeps GET /api/rooms/{id} independent of the actor's progress.
 */
final class CallRoster:
  private val snapshots = new ConcurrentHashMap[RoomId, CallSnapshot]()

  def participants(roomId: RoomId): Vector[AccountId] =
    Option(snapshots.get(roomId)).map(_.participants).getOrElse(Vector.empty)

  private[call] def publish(roomId: RoomId, snapshot: CallSnapshot): Unit =
    snapshots.put(roomId, snapshot)
    ()

  private[call] def clear(roomId: RoomId): Unit =
    snapshots.remove(roomId)
    ()
