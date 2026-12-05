package com.worxbend.vesper.room

import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.MessageId

/** Room events that open sockets hear about. Implemented by the socket hub; every call is fire-and-forget. */
trait RoomNotices:
  /** A new or repeated invite; the invitee's sockets get an `invite` frame. */
  def invited(issued: IssuedInvite): Unit

  /** The invitee declined; the inviter's sockets get an `inviteDeclined` frame. */
  def inviteDeclined(invite: Invite): Unit

  /** The account's read marker moved; every socket of that account gets a `read` frame. */
  def markedRead(accountId: AccountId, roomId: RoomId, messageId: MessageId): Unit

/** An invite as stored, with the name of the group room it is for. */
final case class IssuedInvite(invite: Invite, roomName: String)
