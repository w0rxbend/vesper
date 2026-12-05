package com.worxbend.vesper.room

import java.sql.PreparedStatement
import java.sql.ResultSet

import com.worxbend.vesper.Sql
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.message.MessageKind

/** One row of the "my rooms" list. */
final case class RoomSummary(
  id: RoomId,
  name: String,
  direct: Boolean,
  creatorId: AccountId,
  memberCount: Int,
  callMode: CallMode,
  lastMessage: Option[LastMessage],
  peer: Option[AccountCard],
  unreadCount: Int,
  lastReadMessageId: Option[String],
)

/** A preview of the newest log line; `body` is cut to `RoomSummaries.PreviewChars`. */
final case class LastMessage(authorId: AccountId, body: String, kind: MessageKind, createdAt: Long)

private[room] object RoomSummaries:
  val PreviewChars: Int = 280
  /** Unread counts stop here; the client shows "999+". */
  val UnreadCap: Int = 999

  /**
   * Loads every room `accountId` is a member of in one query. Rooms where the
   * account is not a member never match the membership join, so they cannot be
   * listed. The newest message per room comes from the room index
   * (messages_by_room includes rowid), so the subquery is an index seek.
   *
   * The unread count walks the same index from the read marker forward and stops
   * after `UnreadCap` matches, so a long unread backlog costs at most that many
   * row lookups per room. A room with no marker counts from its first message.
   * Only text messages count; call lines do not, which matches the web client.
   */
  def load(sql: Sql, accountId: AccountId): Vector[RoomSummary] =
    sql.query(SelectSummaries, statement => bind(statement, accountId), rows => readAll(rows))

  private val SelectSummaries: String =
    "SELECT r.id, r.name, r.direct, r.creator_id, r.call_mode, " +
      "(SELECT COUNT(*) FROM memberships c WHERE c.room_id = r.id), " +
      "lm.author_id, substr(lm.body, 1, " + PreviewChars + "), lm.kind, lm.created_at, " +
      "peer.id, peer.handle, peer.display_name, peer.avatar_file_id, " +
      "rr.last_read_message_id, " +
      "(SELECT COUNT(*) FROM (SELECT 1 FROM messages u WHERE u.room_id = r.id " +
      "AND u.rowid > COALESCE(rr.last_read_rowid, 0) AND u.author_id <> ?1 AND u.kind = 'text' LIMIT " + UnreadCap + ")) " +
      "FROM memberships m " +
      "JOIN rooms r ON r.id = m.room_id " +
      "LEFT JOIN messages lm ON lm.rowid = " +
      "(SELECT x.rowid FROM messages x WHERE x.room_id = r.id ORDER BY x.rowid DESC LIMIT 1) " +
      "LEFT JOIN accounts peer ON r.direct = 1 AND peer.id = " +
      "CASE WHEN r.pair_low = ?1 THEN r.pair_high ELSE r.pair_low END " +
      "LEFT JOIN room_reads rr ON rr.account_id = m.account_id AND rr.room_id = r.id " +
      "WHERE m.account_id = ?1 " +
      "ORDER BY COALESCE(lm.created_at, r.created_at) DESC, r.rowid DESC"

  private def bind(statement: PreparedStatement, accountId: AccountId): Unit =
    statement.setString(1, accountId.text)

  private def readAll(rows: ResultSet): Vector[RoomSummary] =
    val found = Vector.newBuilder[RoomSummary]
    while rows.next() do found += summaryFrom(rows)
    found.result()

  private def summaryFrom(rows: ResultSet): RoomSummary =
    val peer = Option(rows.getString(11)).map { id =>
      AccountCard(AccountId(id), rows.getString(12), rows.getString(13), Option(rows.getString(14)))
    }
    val direct = rows.getInt(3) == 1
    RoomSummary(
      id = RoomId(rows.getString(1)),
      // A direct room has no stored name; it shows the other member's display name.
      name = if direct then peer.map(_.displayName).getOrElse("") else rows.getString(2),
      direct = direct,
      creatorId = AccountId(rows.getString(4)),
      memberCount = rows.getInt(6),
      callMode = CallMode.parse(rows.getString(5)),
      lastMessage = lastMessageFrom(rows),
      peer = peer,
      unreadCount = rows.getInt(16),
      lastReadMessageId = Option(rows.getString(15)),
    )

  private def lastMessageFrom(rows: ResultSet): Option[LastMessage] =
    Option(rows.getString(7)).map { authorId =>
      LastMessage(AccountId(authorId), rows.getString(8), MessageKind.parse(rows.getString(9)), rows.getLong(10))
    }
