package com.worxbend.vesper.room

import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId

final case class RoomView(
  id: RoomId,
  name: String,
  creatorId: AccountId,
  direct: Boolean,
  callMode: CallMode,
  members: Vector[AccountCard],
)
