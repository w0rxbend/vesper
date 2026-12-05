package com.worxbend.vesper.room

import java.sql.PreparedStatement
import java.sql.ResultSet
import scala.annotation.tailrec
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountSearch
import com.worxbend.vesper.account.AccountVisibility
import com.worxbend.vesper.contact.Contacts

final class Rooms(store: Store, accounts: AccountSearch, contacts: Contacts):
  def createGroup(creatorId: AccountId, name: String, roomId: RoomId): RoomView =
    store.transact { sql =>
      insertGroup(sql, roomId, creatorId, name)
      toView(sql, requireRoom(sql, roomId), creatorId)
    }

  def openDirect(openerId: AccountId, otherId: AccountId, roomId: RoomId): Either[RoomRefusal, RoomView] =
    if openerId == otherId then Left(RoomRefusal.Invalid(RoomRefusal.SelfRoom))
    else store.transact(sql => openStored(sql, new DirectOpen(openerId, otherId, roomId)))

  def read(accountId: AccountId, roomId: RoomId): Either[RoomRefusal, RoomView] =
    store.read { sql =>
      findForMember(sql, accountId, roomId) match
        case Some(loaded) => Right(toView(sql, loaded, accountId))
        case None => Left(RoomRefusal.Denied)
    }

  def rename(accountId: AccountId, roomId: RoomId, name: String): Either[RoomRefusal, RoomView] =
    store.transact { sql =>
      findRoom(sql, roomId) match
        case Some(loaded) if isGroupCreator(loaded, accountId) => Right(renameStored(sql, loaded, name))
        case _ => Left(RoomRefusal.Denied)
    }

  def invite(
    fromId: AccountId,
    roomId: RoomId,
    toId: AccountId,
    inviteId: String,
  ): Either[RoomRefusal, IssuedInvite] =
    if fromId == toId then Left(RoomRefusal.Invalid(RoomRefusal.SelfInvite))
    else store.transact(sql => inviteContact(sql, new InviteDraft(fromId, roomId, toId, inviteId)))

  def accept(accountId: AccountId, inviteId: String): Either[RoomRefusal, Invite] =
    store.transact(sql => acceptLoaded(sql, accountId, loadInvite(sql, inviteId)))

  def revoke(accountId: AccountId, inviteId: String): Either[RoomRefusal, Invite] =
    store.transact(sql => revokeLoaded(sql, accountId, loadInvite(sql, inviteId)))

  /** The invitee turns the invite down. It leaves the invitee's list; the inviter sees it as declined. */
  def decline(accountId: AccountId, inviteId: String): Either[RoomRefusal, Invite] =
    store.transact(sql => declineLoaded(sql, accountId, loadInvite(sql, inviteId)))

  /** Invites the account sent, and pending or settled invites it received that it did not decline. */
  def invitesFor(accountId: AccountId): Vector[ListedInvite] =
    store.read(sql => sql.query(SelectInvitesFor, statement => statement.setString(1, accountId.text), collectInvites))

  def isMember(accountId: AccountId, roomId: RoomId): Boolean =
    store.read(sql => isMember(sql, roomId, accountId))

  def isMember(sql: Sql, roomId: RoomId, accountId: AccountId): Boolean =
    sql.query(SelectMember, statement => bindMember(statement, roomId, accountId), hasRow)

  /** The room's call mode when `accountId` is a member; None for a non-member or a missing room. */
  def memberCallMode(accountId: AccountId, roomId: RoomId): Option[CallMode] =
    store.read(sql => findForMember(sql, accountId, roomId).map(_.callMode))

  /** The member's card (for the display name in a call token), or None for a non-member. */
  def memberCard(sql: Sql, roomId: RoomId, accountId: AccountId): Option[AccountCard] =
    members(sql, roomId).find(_.id == accountId)

  def memberIds(sql: Sql, roomId: RoomId): Vector[AccountId] =
    members(sql, roomId).map(_.id)

  /** Every room the account belongs to, newest activity first. */
  def summaries(accountId: AccountId): Vector[RoomSummary] =
    store.read(sql => RoomSummaries.load(sql, accountId))

  /**
   * Moves an idle room to `mode` and records `callId` (the call_started message id).
   * Returns false when a call is already up; the conditional UPDATE is the claim, so
   * two concurrent starts cannot both succeed.
   */
  def claimIdleCall(sql: Sql, roomId: RoomId, mode: CallMode, callId: String): Boolean =
    sql.update(ClaimCall, statement => bindClaim(statement, mediaText(mode), callId, roomId)) == 1

  /** The running call in the room, if any. */
  def currentCall(sql: Sql, roomId: RoomId): Option[ActiveCall] =
    sql.query(SelectCall, statement => statement.setString(1, roomId.text), readActiveCall)

  /**
   * Ends the call `callId` and returns its mode. Returns None when that call is
   * already over or a newer call replaced it, so a repeated or late end request
   * can never close a different call or write a second call_ended row.
   */
  def endCall(sql: Sql, roomId: RoomId, callId: String): Option[CallMode] =
    currentCall(sql, roomId) match
      case Some(active) if active.callId == callId =>
        val updated = sql.update(EndCall, statement => bindEnd(statement, roomId, callId))
        if updated == 1 then Some(active.mode) else None
      case _ => None

  /** Every room whose row says a call is up, with when and by whom it started. */
  def liveCalls(sql: Sql): Vector[LiveCallRow] =
    sql.query(SelectLiveCalls, _ => (), readLiveCalls)

  def facts(sql: Sql, roomId: RoomId): Option[RoomFacts] =
    findRoom(sql, roomId).map(toFacts)

  private val MemberCap: Long = 8L

  private val InsertRoom: String =
    "INSERT INTO rooms(id, creator_id, name, direct, call_mode, created_at) VALUES (?, ?, ?, 0, 'idle', ?)"
  private val InsertDirect: String =
    "INSERT INTO rooms(id, creator_id, name, direct, call_mode, pair_low, pair_high, created_at) " +
      "VALUES (?, ?, ?, 1, 'idle', ?, ?, ?)"
  private val SelectDirect: String =
    "SELECT id, name, creator_id, direct, call_mode FROM rooms " +
      "WHERE direct = 1 AND pair_low = ? AND pair_high = ?"
  private val UnstoredDirectName: String = ""
  private val InsertMember: String =
    "INSERT INTO memberships(room_id, account_id) VALUES (?, ?)"
  private val SelectRoom: String =
    "SELECT id, name, creator_id, direct, call_mode FROM rooms WHERE id = ?"
  private val SelectForMember: String =
    "SELECT r.id, r.name, r.creator_id, r.direct, r.call_mode FROM rooms r " +
      "JOIN memberships m ON m.room_id = r.id WHERE r.id = ? AND m.account_id = ?"
  private val UpdateName: String =
    "UPDATE rooms SET name = ? WHERE id = ?"
  private val ClaimCall: String =
    "UPDATE rooms SET call_mode = ?, call_id = ? WHERE id = ? AND call_mode = 'idle'"
  private val SelectCall: String =
    "SELECT call_mode, call_id FROM rooms WHERE id = ? AND call_mode != 'idle' AND call_id IS NOT NULL"
  private val EndCall: String =
    "UPDATE rooms SET call_mode = 'idle', call_id = NULL WHERE id = ? AND call_id = ?"
  private val SelectLiveCalls: String =
    "SELECT r.id, r.call_mode, r.call_id, COALESCE(m.created_at, 0), COALESCE(m.author_id, r.creator_id) " +
      "FROM rooms r LEFT JOIN messages m ON m.id = r.call_id " +
      "WHERE r.call_mode != 'idle' AND r.call_id IS NOT NULL"
  private val SelectMembers: String =
    "SELECT a.id, a.handle, a.display_name, a.avatar_file_id FROM memberships m " +
      "JOIN accounts a ON a.id = m.account_id WHERE m.room_id = ? ORDER BY m.rowid"
  private val SelectMember: String =
    "SELECT 1 FROM memberships WHERE room_id = ? AND account_id = ?"
  private val CountMembers: String =
    "SELECT COUNT(*) FROM memberships WHERE room_id = ?"
  private val SelectInvite: String =
    "SELECT id, room_id, from_id, to_id, status FROM invites WHERE id = ?"
  private val SelectInvitesFor: String =
    "SELECT i.id, i.room_id, i.from_id, i.to_id, i.status, other.handle, other.display_name, " +
      "r.name, inviter.handle, inviter.display_name, " + AccountVisibility.avatarSql("?1", "inviter") + " " +
      "FROM invites AS i JOIN accounts AS other ON other.id = " +
      "CASE WHEN i.to_id = ?1 THEN i.from_id ELSE i.to_id END " +
      "JOIN rooms AS r ON r.id = i.room_id " +
      "JOIN accounts AS inviter ON inviter.id = i.from_id " +
      "WHERE i.from_id = ?1 OR (i.to_id = ?1 AND i.status <> 'declined') ORDER BY i.id"
  private val SelectPending: String =
    "SELECT id, room_id, from_id, to_id, status FROM invites " +
      "WHERE room_id = ? AND to_id = ? AND status = 'pending'"
  private val InsertInvite: String =
    "INSERT INTO invites(id, room_id, from_id, to_id, status) VALUES (?, ?, ?, ?, 'pending')"
  private val UpdateInvite: String =
    "UPDATE invites SET status = ? WHERE id = ?"

  private def insertGroup(sql: Sql, roomId: RoomId, creatorId: AccountId, name: String): Unit =
    sql.update(InsertRoom, statement => bindRoom(statement, roomId, creatorId, name, System.currentTimeMillis()))
    sql.update(InsertMember, statement => bindMember(statement, roomId, creatorId))
    ()

  private def openStored(sql: Sql, draft: DirectOpen): Either[RoomRefusal, RoomView] =
    if !accounts.exists(sql, draft.otherId) then Left(RoomRefusal.Invalid(RoomRefusal.UnknownAccount))
    else if !contacts.areContacts(sql, draft.openerId, draft.otherId) then
      Left(RoomRefusal.Conflict(RoomRefusal.NotContact))
    else Right(directView(sql, draft))

  private def directView(sql: Sql, draft: DirectOpen): RoomView =
    findDirect(sql, draft) match
      case Some(loaded) => toView(sql, loaded, draft.openerId)
      case None => insertDirect(sql, draft)

  private def findDirect(sql: Sql, draft: DirectOpen): Option[RoomRow] =
    val pair = orderedIds(draft.openerId, draft.otherId)
    sql.query(SelectDirect, statement => bindPair(statement, pair), readRoom)

  private def insertDirect(sql: Sql, draft: DirectOpen): RoomView =
    val pair = orderedIds(draft.openerId, draft.otherId)
    sql.update(InsertDirect, statement => bindDirect(statement, draft, pair))
    sql.update(InsertMember, statement => bindMember(statement, draft.roomId, draft.openerId))
    sql.update(InsertMember, statement => bindMember(statement, draft.roomId, draft.otherId))
    toView(sql, requireRoom(sql, draft.roomId), draft.openerId)

  private def bindDirect(statement: PreparedStatement, draft: DirectOpen, pair: AccountPair): Unit =
    statement.setString(1, draft.roomId.text)
    statement.setString(2, draft.openerId.text)
    statement.setString(3, UnstoredDirectName)
    statement.setString(4, pair.low)
    statement.setString(5, pair.high)
    statement.setLong(6, System.currentTimeMillis())

  private def bindPair(statement: PreparedStatement, pair: AccountPair): Unit =
    statement.setString(1, pair.low)
    statement.setString(2, pair.high)

  private def orderedIds(left: AccountId, right: AccountId): AccountPair =
    if left.text < right.text then new AccountPair(left.text, right.text)
    else new AccountPair(right.text, left.text)

  private def bindRoom(
    statement: PreparedStatement,
    roomId: RoomId,
    creatorId: AccountId,
    name: String,
    createdAt: Long,
  ): Unit =
    statement.setString(1, roomId.text)
    statement.setString(2, creatorId.text)
    statement.setString(3, name)
    statement.setLong(4, createdAt)

  private def bindClaim(statement: PreparedStatement, mode: String, callId: String, roomId: RoomId): Unit =
    statement.setString(1, mode)
    statement.setString(2, callId)
    statement.setString(3, roomId.text)

  private def bindEnd(statement: PreparedStatement, roomId: RoomId, callId: String): Unit =
    statement.setString(1, roomId.text)
    statement.setString(2, callId)

  private def readActiveCall(rows: ResultSet): Option[ActiveCall] =
    if !rows.next() then None else Some(ActiveCall(CallMode.parse(rows.getString(1)), rows.getString(2)))

  private def readLiveCalls(rows: ResultSet): Vector[LiveCallRow] =
    val found = Vector.newBuilder[LiveCallRow]
    while rows.next() do
      found += LiveCallRow(
        RoomId(rows.getString(1)),
        CallMode.parse(rows.getString(2)),
        rows.getString(3),
        rows.getLong(4),
        AccountId(rows.getString(5)),
      )
    found.result()

  private def mediaText(mode: CallMode): String =
    mode match
      case CallMode.Voice => CallMode.text(mode)
      case CallMode.Video => CallMode.text(mode)
      case CallMode.Idle => throw IllegalStateException("Idle is not a started call.")
      case CallMode.Ringing => throw IllegalStateException("Ringing is not a started call.")

  private def bindMember(statement: PreparedStatement, roomId: RoomId, accountId: AccountId): Unit =
    statement.setString(1, roomId.text)
    statement.setString(2, accountId.text)

  private def requireRoom(sql: Sql, roomId: RoomId): RoomRow =
    findRoom(sql, roomId) match
      case Some(loaded) => loaded
      case None => throw IllegalStateException("Room missing after insert.")

  private def findRoom(sql: Sql, roomId: RoomId): Option[RoomRow] =
    sql.query(SelectRoom, statement => statement.setString(1, roomId.text), readRoom)

  private def findForMember(sql: Sql, accountId: AccountId, roomId: RoomId): Option[RoomRow] =
    sql.query(SelectForMember, statement => bindMember(statement, roomId, accountId), readRoom)

  private def readRoom(rows: ResultSet): Option[RoomRow] =
    if !rows.next() then None else Some(roomFrom(rows))

  private def toFacts(loaded: RoomRow): RoomFacts =
    RoomFacts(loaded.creatorId, loaded.direct)

  private def roomFrom(rows: ResultSet): RoomRow =
    new RoomRow(
      RoomId(rows.getString(1)),
      rows.getString(2),
      AccountId(rows.getString(3)),
      rows.getInt(4) == 1,
      CallMode.parse(rows.getString(5)),
    )

  private def toView(sql: Sql, loaded: RoomRow, viewerId: AccountId): RoomView =
    val roomMembers = members(sql, loaded.id)
    RoomView(
      loaded.id,
      shownName(loaded, viewerId, roomMembers),
      loaded.creatorId,
      loaded.direct,
      loaded.callMode,
      roomMembers,
    )

  private def shownName(loaded: RoomRow, viewerId: AccountId, roomMembers: Vector[AccountCard]): String =
    if !loaded.direct then loaded.name else otherDisplayName(roomMembers, viewerId)

  private def otherDisplayName(roomMembers: Vector[AccountCard], viewerId: AccountId): String =
    roomMembers.find(_.id != viewerId) match
      case Some(other) => other.displayName
      case None => throw IllegalStateException("Direct room has no other member.")

  /** A direct room always holds exactly its contact pair, so nobody can be invited into one. */
  private def isDirect(sql: Sql, roomId: RoomId): Boolean =
    findRoom(sql, roomId).exists(_.direct)

  private def isGroupCreator(loaded: RoomRow, accountId: AccountId): Boolean =
    loaded.creatorId == accountId && !loaded.direct

  private def members(sql: Sql, roomId: RoomId): Vector[AccountCard] =
    sql.query(SelectMembers, statement => statement.setString(1, roomId.text), readMembers)

  private def readMembers(rows: ResultSet): Vector[AccountCard] =
    readReversed(rows, Nil).reverse.toVector

  @tailrec
  private def readReversed(rows: ResultSet, found: List[AccountCard]): List[AccountCard] =
    if !rows.next() then found
    else readReversed(rows, memberFrom(rows) :: found)

  private def memberFrom(rows: ResultSet): AccountCard =
    AccountCard(AccountId(rows.getString(1)), rows.getString(2), rows.getString(3), Option(rows.getString(4)))

  private def renameStored(sql: Sql, loaded: RoomRow, name: String): RoomView =
    sql.update(UpdateName, statement => bindName(statement, loaded.id, name))
    toView(sql, requireRoom(sql, loaded.id), loaded.creatorId)

  private def bindName(statement: PreparedStatement, roomId: RoomId, name: String): Unit =
    statement.setString(1, name)
    statement.setString(2, roomId.text)

  private def inviteContact(sql: Sql, draft: InviteDraft): Either[RoomRefusal, IssuedInvite] =
    if !isMember(sql, draft.roomId, draft.fromId) then Left(RoomRefusal.Denied)
    else
      findRoom(sql, draft.roomId) match
        case Some(group) if !group.direct => inviteIntoGroup(sql, draft).map(IssuedInvite(_, group.name))
        case _ => Left(RoomRefusal.Denied)

  private def inviteIntoGroup(sql: Sql, draft: InviteDraft): Either[RoomRefusal, Invite] =
    if isMember(sql, draft.roomId, draft.toId) then
      Left(RoomRefusal.Conflict(RoomRefusal.AlreadyMember))
    else if !accounts.exists(sql, draft.toId) then Left(RoomRefusal.Invalid(RoomRefusal.UnknownAccount))
    else if !contacts.areContacts(sql, draft.fromId, draft.toId) then
      Left(RoomRefusal.Conflict(RoomRefusal.NotContact))
    else Right(pendingOrNew(sql, draft))

  private def pendingOrNew(sql: Sql, draft: InviteDraft): Invite =
    pending(sql, draft.roomId, draft.toId) match
      case Some(existing) => existing
      case None => insertInvite(sql, draft)

  private def pending(sql: Sql, roomId: RoomId, toId: AccountId): Option[Invite] =
    sql.query(SelectPending, statement => bindMember(statement, roomId, toId), readInvite)

  private def insertInvite(sql: Sql, draft: InviteDraft): Invite =
    sql.update(InsertInvite, statement => bindInvite(statement, draft))
    Invite(draft.inviteId, draft.roomId, draft.fromId, draft.toId, InviteStatus.Pending)

  private def bindInvite(statement: PreparedStatement, draft: InviteDraft): Unit =
    statement.setString(1, draft.inviteId)
    statement.setString(2, draft.roomId.text)
    statement.setString(3, draft.fromId.text)
    statement.setString(4, draft.toId.text)

  private def acceptLoaded(sql: Sql, accountId: AccountId, loaded: Option[Invite]): Either[RoomRefusal, Invite] =
    loaded match
      case Some(invite) if invite.toId == accountId => acceptByInvitee(sql, invite)
      case _ => Left(RoomRefusal.Denied)

  private def acceptByInvitee(sql: Sql, invite: Invite): Either[RoomRefusal, Invite] =
    invite.status match
      case InviteStatus.Pending => acceptPending(sql, invite)
      case InviteStatus.Accepted => Right(invite)
      case InviteStatus.Revoked => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))
      case InviteStatus.Declined => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))

  private def acceptPending(sql: Sql, invite: Invite): Either[RoomRefusal, Invite] =
    if isDirect(sql, invite.roomId) then Left(RoomRefusal.Denied)
    else if memberCount(sql, invite.roomId) >= MemberCap then Left(RoomRefusal.Conflict(RoomRefusal.RoomFull))
    else Right(addMember(sql, invite))

  private def addMember(sql: Sql, invite: Invite): Invite =
    sql.update(InsertMember, statement => bindMember(statement, invite.roomId, invite.toId))
    ReadMarkers.startAtNewest(sql, invite.toId, invite.roomId, System.currentTimeMillis())
    markInvite(sql, invite.id, InviteStatus.Accepted)
    invite.copy(status = InviteStatus.Accepted)

  private def revokeLoaded(sql: Sql, accountId: AccountId, loaded: Option[Invite]): Either[RoomRefusal, Invite] =
    loaded match
      case Some(invite) if invite.fromId == accountId => revokeByInviter(sql, invite)
      case _ => Left(RoomRefusal.Denied)

  private def revokeByInviter(sql: Sql, invite: Invite): Either[RoomRefusal, Invite] =
    invite.status match
      case InviteStatus.Pending => Right(markRevoked(sql, invite))
      case InviteStatus.Revoked => Right(invite)
      case InviteStatus.Accepted => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))
      case InviteStatus.Declined => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))

  private def declineLoaded(sql: Sql, accountId: AccountId, loaded: Option[Invite]): Either[RoomRefusal, Invite] =
    loaded match
      case Some(invite) if invite.toId == accountId => declineByInvitee(sql, invite)
      case _ => Left(RoomRefusal.Denied)

  private def declineByInvitee(sql: Sql, invite: Invite): Either[RoomRefusal, Invite] =
    invite.status match
      case InviteStatus.Pending =>
        markInvite(sql, invite.id, InviteStatus.Declined)
        Right(invite.copy(status = InviteStatus.Declined))
      case InviteStatus.Declined => Right(invite)
      case InviteStatus.Accepted => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))
      case InviteStatus.Revoked => Left(RoomRefusal.Invalid(RoomRefusal.InvalidRequest))

  private def markRevoked(sql: Sql, invite: Invite): Invite =
    markInvite(sql, invite.id, InviteStatus.Revoked)
    invite.copy(status = InviteStatus.Revoked)

  private def markInvite(sql: Sql, inviteId: String, status: InviteStatus): Unit =
    sql.update(UpdateInvite, statement => bindStatus(statement, inviteId, status))
    ()

  private def bindStatus(statement: PreparedStatement, inviteId: String, status: InviteStatus): Unit =
    statement.setString(1, InviteStatus.text(status))
    statement.setString(2, inviteId)

  private def memberCount(sql: Sql, roomId: RoomId): Long =
    sql.query(CountMembers, statement => statement.setString(1, roomId.text), readCount)

  private def loadInvite(sql: Sql, inviteId: String): Option[Invite] =
    sql.query(SelectInvite, statement => statement.setString(1, inviteId), readInvite)

  private def readInvite(rows: ResultSet): Option[Invite] =
    if !rows.next() then None else Some(inviteFrom(rows))

  private def collectInvites(rows: ResultSet): Vector[ListedInvite] =
    reverseInvites(rows, Nil).reverse.toVector

  @tailrec
  private def reverseInvites(rows: ResultSet, found: List[ListedInvite]): List[ListedInvite] =
    if !rows.next() then found else reverseInvites(rows, listedInvite(rows) :: found)

  private def listedInvite(rows: ResultSet): ListedInvite =
    val invite = inviteFrom(rows)
    val inviter = AccountCard(invite.fromId, rows.getString(9), rows.getString(10), Option(rows.getString(11)))
    ListedInvite(invite, rows.getString(6), rows.getString(7), rows.getString(8), inviter)

  private def inviteFrom(rows: ResultSet): Invite =
    Invite(
      rows.getString(1),
      RoomId(rows.getString(2)),
      AccountId(rows.getString(3)),
      AccountId(rows.getString(4)),
      InviteStatus.parse(rows.getString(5)),
    )

  private def readCount(rows: ResultSet): Long =
    if rows.next() then rows.getLong(1) else 0L

  private def hasRow(rows: ResultSet): Boolean =
    rows.next()

  private final class RoomRow(
    val id: RoomId,
    val name: String,
    val creatorId: AccountId,
    val direct: Boolean,
    val callMode: CallMode,
  )

  private final class DirectOpen(val openerId: AccountId, val otherId: AccountId, val roomId: RoomId)

  private final class AccountPair(val low: String, val high: String)

  private final class InviteDraft(
    val fromId: AccountId,
    val roomId: RoomId,
    val toId: AccountId,
    val inviteId: String,
  )

/** One GET /api/invites row: `handle` and `displayName` name the other side of the invite. */
private[room] final case class ListedInvite(
  invite: Invite,
  handle: String,
  displayName: String,
  roomName: String,
  inviter: AccountCard,
)

/** The running call on a room row. `callId` is the id of its call_started message. */
final case class ActiveCall(mode: CallMode, callId: String)

/** A room the database says has a call up, as loaded at startup and by reconcile. */
final case class LiveCallRow(roomId: RoomId, mode: CallMode, callId: String, startedAt: Long, starterId: AccountId)
