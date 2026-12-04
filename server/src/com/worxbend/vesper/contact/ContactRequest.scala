package com.worxbend.vesper.contact

import com.worxbend.vesper.account.AccountId

final case class ContactRequest(id: String, fromId: AccountId, toId: AccountId, status: RequestStatus)
