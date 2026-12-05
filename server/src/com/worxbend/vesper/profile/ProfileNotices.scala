package com.worxbend.vesper.profile

import com.worxbend.vesper.account.AccountId

/** Profile events other parts of the server react to. Calls run on the database dispatcher, after the commit. */
trait ProfileNotices:
  /** The settings document now has `version`; the account's sockets are told to refetch it. */
  def settingsChanged(accountId: AccountId, version: Long): Unit

  /** The status or `privacy.showStatus` may have changed; contacts may need a presence frame. */
  def presenceInputsChanged(accountId: AccountId): Unit
