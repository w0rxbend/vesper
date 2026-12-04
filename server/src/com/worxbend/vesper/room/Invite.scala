package com.worxbend.vesper.room

import com.worxbend.vesper.account.AccountId

final case class Invite(
  id: String,
  roomId: RoomId,
  fromId: AccountId,
  toId: AccountId,
  status: InviteStatus,
)
