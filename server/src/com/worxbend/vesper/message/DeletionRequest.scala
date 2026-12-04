package com.worxbend.vesper.message

import com.worxbend.vesper.account.AccountId

final case class DeletionRequest(
  id: String,
  messageId: MessageId,
  requesterId: AccountId,
  status: DeletionStatus,
)
