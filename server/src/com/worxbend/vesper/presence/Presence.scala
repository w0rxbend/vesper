package com.worxbend.vesper.presence

import java.sql.PreparedStatement
import java.sql.ResultSet
import java.util.concurrent.ConcurrentHashMap

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountStatus
import com.worxbend.vesper.account.PresenceSetting
import com.worxbend.vesper.profile.SettingsDocument
import com.worxbend.vesper.socket.PresenceFeed
import com.worxbend.vesper.socket.PresenceNotice
import com.worxbend.vesper.socket.PresenceShift
import com.worxbend.vesper.socket.SocketJson

import scala.concurrent.ExecutionContext
import scala.concurrent.Future

/**
 * Online presence. The hub reports which accounts hold a socket (after its
 * disconnect grace); the stored status and `privacy.showStatus` decide what
 * contacts see. A change is pushed to the sockets of the account's contacts.
 *
 * State lives in memory, which is correct for the single server process this
 * app runs as. `lastShown` remembers what contacts were last told, so a refresh
 * that changes nothing visible sends nothing. Accounts shown offline are not kept.
 */
final class Presence(store: Store, database: ExecutionContext) extends PresenceFeed:
  private val connected = ConcurrentHashMap.newKeySet[AccountId]()
  private val lastShown = new ConcurrentHashMap[AccountId, ShownStatus]()

  def shifted(accountId: AccountId, isConnected: Boolean): Future[PresenceShift] =
    if isConnected then connected.add(accountId) else connected.remove(accountId)
    Future(refresh(accountId))(using database)

  /**
   * Recomputes what others see after the account's connection, status or
   * settings changed. An account that no longer exists is hidden and announced
   * to nobody. Blocks on JDBC: call it on the database dispatcher.
   */
  def refresh(accountId: AccountId): PresenceShift =
    store.read(sql => setting(sql, accountId).map(found => (found, contactIds(sql, accountId)))) match
      case None => PresenceShift(accountId, isShown = false, notice = None)
      case Some((found, contacts)) =>
        val shown = shownStatus(accountId, found)
        val notice = Option.when(changed(accountId, shown)) {
          PresenceNotice(contacts, SocketJson.presence(accountId, ShownStatus.text(shown)))
        }
        PresenceShift(accountId, shown != ShownStatus.Offline, notice)

  def shownStatus(accountId: AccountId, setting: PresenceSetting): ShownStatus =
    if !connected.contains(accountId) || !setting.showStatus then ShownStatus.Offline
    else
      setting.status match
        case AccountStatus.Online => ShownStatus.Online
        case AccountStatus.Idle => ShownStatus.Idle
        case AccountStatus.Dnd => ShownStatus.Dnd
        case AccountStatus.Invisible => ShownStatus.Offline

  // Two refreshes can run at once; the atomic swap lets only one of them report a change.
  private def changed(accountId: AccountId, shown: ShownStatus): Boolean =
    val previous =
      if shown == ShownStatus.Offline then lastShown.remove(accountId)
      else lastShown.put(accountId, shown)
    Option(previous).getOrElse(ShownStatus.Offline) != shown

  private val SelectSetting: String =
    "SELECT status, " + SettingsDocument.showStatusSql("accounts.id") + " FROM accounts WHERE id = ?"

  private val SelectContactIds: String =
    "SELECT CASE WHEN account_low = ?1 THEN account_high ELSE account_low END FROM contacts " +
      "WHERE account_low = ?1 OR account_high = ?1"

  private def setting(sql: Sql, accountId: AccountId): Option[PresenceSetting] =
    sql.query(SelectSetting, statement => bindAccount(statement, accountId), readSetting)

  private def contactIds(sql: Sql, accountId: AccountId): Vector[AccountId] =
    sql.query(SelectContactIds, statement => bindAccount(statement, accountId), readIds)

  private def bindAccount(statement: PreparedStatement, accountId: AccountId): Unit =
    statement.setString(1, accountId.text)

  private def readSetting(rows: ResultSet): Option[PresenceSetting] =
    if !rows.next() then None
    else Some(PresenceSetting(AccountStatus.stored(rows.getString(1)), rows.getInt(2) == 1))

  private def readIds(rows: ResultSet): Vector[AccountId] =
    val found = Vector.newBuilder[AccountId]
    while rows.next() do found += AccountId(rows.getString(1))
    found.result()
