package com.worxbend.vesper.room

import com.worxbend.vesper.account.AccountId

final case class RoomFacts(creatorId: AccountId, direct: Boolean)
