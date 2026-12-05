package com.worxbend.vesper.account

import java.sql.PreparedStatement

import com.worxbend.vesper.Sql

/**
 * Who may see an account's avatar: the account itself, its contacts, and every
 * account it shares a room with. Everyone else gets no avatar address and a 404
 * from GET /api/avatars/{id}, so a stranger found in search shows no picture.
 *
 * The rule is one SQL expression, so list queries apply it per row without a
 * second round trip.
 */
object AccountVisibility:
  def canSee(sql: Sql, viewerId: AccountId, targetId: AccountId): Boolean =
    sql.query(SelectVisible, statement => bindPair(statement, viewerId, targetId), isTrue)

  /**
   * SQL that is true when the account id `viewer` may see the account id `target`.
   * Both are SQL expressions from code (a numbered parameter or a column), never input.
   */
  def rule(viewer: String, target: String): String =
    s"($target = $viewer " +
      "OR EXISTS (SELECT 1 FROM contacts WHERE " +
      s"account_low = min($viewer, $target) AND account_high = max($viewer, $target)) " +
      "OR EXISTS (SELECT 1 FROM memberships AS seen_by JOIN memberships AS seen ON seen.room_id = seen_by.room_id " +
      s"WHERE seen_by.account_id = $viewer AND seen.account_id = $target))"

  /** SQL for the avatar file id of the accounts row aliased `account`, or NULL when `viewer` may not see it. */
  def avatarSql(viewer: String, account: String): String =
    s"CASE WHEN ${rule(viewer, account + ".id")} THEN $account.avatar_file_id END"

  private val SelectVisible: String = "SELECT " + rule("?1", "?2")

  private def isTrue(rows: java.sql.ResultSet): Boolean =
    rows.next() && rows.getInt(1) == 1

  private def bindPair(statement: PreparedStatement, viewerId: AccountId, targetId: AccountId): Unit =
    statement.setString(1, viewerId.text)
    statement.setString(2, targetId.text)
