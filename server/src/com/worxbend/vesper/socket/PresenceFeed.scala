package com.worxbend.vesper.socket

import com.worxbend.vesper.account.AccountId

import scala.concurrent.Future

/**
 * Where the hub reports that an account came online (its first socket attached) or
 * went offline (its last socket stayed gone for the disconnect grace). The answer
 * says whether others may now see the account, and carries the frame to send if
 * what they see changed.
 */
trait PresenceFeed:
  def shifted(accountId: AccountId, isConnected: Boolean): Future[PresenceShift]

/** A rendered frame and the accounts whose sockets receive it. */
final case class PresenceNotice(recipients: Vector[AccountId], frame: String)

/**
 * The outcome of one presence refresh. `isShown` is false while the account is
 * offline, invisible, or hides its status; the hub then leaves it out of room
 * rosters. `notice` is the frame for its contacts when what they see changed.
 */
final case class PresenceShift(accountId: AccountId, isShown: Boolean, notice: Option[PresenceNotice])
