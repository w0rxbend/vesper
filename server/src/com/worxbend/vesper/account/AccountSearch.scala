package com.worxbend.vesper.account

import java.sql.PreparedStatement
import java.sql.ResultSet
import java.util.Locale
import scala.annotation.tailrec
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store

final class AccountSearch(store: Store):
  /**
   * At most `MaxHits` accounts whose handle or display name contains the query.
   * A query shorter than `MinQueryLength` finds nothing, so the directory cannot be
   * listed one letter at a time. A hit carries its avatar only when `viewerId`
   * may see it (see AccountVisibility).
   */
  def search(viewerId: AccountId, rawQuery: String): Vector[AccountCard] =
    val needle = rawQuery.toLowerCase(Locale.ROOT)
    if needle.length < AccountSearch.MinQueryLength then Vector.empty
    else store.read(sql => cards(sql, needle, viewerId))

  def exists(accountId: AccountId): Boolean =
    store.read(sql => rowExists(sql, accountId))

  def exists(sql: Sql, accountId: AccountId): Boolean =
    rowExists(sql, accountId)

  private val SearchAccounts: String =
    "SELECT a.id, a.handle, a.display_name, " + AccountVisibility.avatarSql("?2", "a") + " FROM accounts AS a " +
      "WHERE instr(lower(a.handle), ?1) > 0 OR instr(lower(a.display_name), ?1) > 0 " +
      "ORDER BY a.handle, a.id LIMIT " + AccountSearch.MaxHits

  private val ExistsAccount: String =
    "SELECT 1 FROM accounts WHERE id = ?"

  private def cards(sql: Sql, needle: String, viewerId: AccountId): Vector[AccountCard] =
    sql.query(SearchAccounts, statement => bindSearch(statement, needle, viewerId), readCards)

  private def bindSearch(statement: PreparedStatement, needle: String, viewerId: AccountId): Unit =
    statement.setString(1, needle)
    statement.setString(2, viewerId.text)

  private def readCards(rows: ResultSet): Vector[AccountCard] =
    readReversed(rows, Nil).reverse.toVector

  @tailrec
  private def readReversed(rows: ResultSet, found: List[AccountCard]): List[AccountCard] =
    if !rows.next() then found
    else readReversed(rows, card(rows) :: found)

  private def card(rows: ResultSet): AccountCard =
    AccountCard(AccountId(rows.getString(1)), rows.getString(2), rows.getString(3), Option(rows.getString(4)))

  private def rowExists(sql: Sql, accountId: AccountId): Boolean =
    sql.query(ExistsAccount, statement => statement.setString(1, accountId.text), hasRow)

  private def hasRow(rows: ResultSet): Boolean =
    rows.next()

object AccountSearch:
  val MinQueryLength: Int = 2
  val MaxHits: Int = 20
