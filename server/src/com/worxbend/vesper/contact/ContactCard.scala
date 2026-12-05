package com.worxbend.vesper.contact

import java.sql.ResultSet

import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountStatus
import com.worxbend.vesper.account.PresenceSetting

/** An account card with the profile fields contacts see: status text and what decides presence. */
final case class ContactCard(card: AccountCard, setting: PresenceSetting, statusText: String)

object ContactCard:
  /**
   * Reads seven columns starting at `first`: id, handle, display_name,
   * avatar_file_id, status, status_text, and the showStatus flag.
   */
  def from(rows: ResultSet, first: Int): ContactCard =
    val card = AccountCard(
      AccountId(rows.getString(first)),
      rows.getString(first + 1),
      rows.getString(first + 2),
      Option(rows.getString(first + 3)),
    )
    val setting = PresenceSetting(AccountStatus.stored(rows.getString(first + 4)), rows.getInt(first + 6) == 1)
    ContactCard(card, setting, rows.getString(first + 5))
