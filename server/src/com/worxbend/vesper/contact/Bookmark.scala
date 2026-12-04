package com.worxbend.vesper.contact

import com.worxbend.vesper.account.AccountId

enum Bookmark:
  case OnAccount(id: String, accountId: AccountId)
  case OnRoom(id: String, roomId: String)
