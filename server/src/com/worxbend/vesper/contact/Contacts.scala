package com.worxbend.vesper.contact

import java.sql.PreparedStatement
import java.sql.ResultSet
import scala.annotation.tailrec
import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountCard
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.account.AccountSearch

final class Contacts(store: Store, accounts: AccountSearch):
  def request(
    fromId: AccountId,
    toId: AccountId,
    requestId: String,
    nowMillis: Long,
  ): Either[ContactRefusal, ContactRequest] =
    if fromId == toId then Left(ContactRefusal.Invalid(ContactRefusal.SelfRequest))
    else if !accounts.exists(toId) then Left(ContactRefusal.Invalid(ContactRefusal.UnknownAccount))
    else store.transact(sql => storedRequest(sql, new NewRequest(fromId, toId, requestId, nowMillis)))

  def accept(accountId: AccountId, requestId: String): Either[ContactRefusal, ContactRequest] =
    store.transact(sql => acceptLoaded(sql, accountId, load(sql, requestId)))

  def decline(accountId: AccountId, requestId: String): Either[ContactRefusal, ContactRequest] =
    store.transact(sql => declineLoaded(sql, accountId, load(sql, requestId)))

  def remove(accountId: AccountId, otherId: AccountId): Either[ContactRefusal, Unit] =
    if accountId == otherId then Left(ContactRefusal.Invalid(ContactRefusal.InvalidRequest))
    else deleteContact(accountId, otherId)

  def cards(accountId: AccountId): Vector[AccountCard] =
    store.read(sql => sql.query(SelectCards, statement => bindThree(statement, accountId), collectCards))

  def requests(accountId: AccountId): Vector[ListedRequest] =
    store.read(sql => sql.query(SelectRequests, statement => bindTwo(statement, accountId), collectRequests))

  def areContacts(sql: Sql, left: AccountId, right: AccountId): Boolean =
    paired(sql, left, right)

  private val DailyCap: Int = 30
  private val DayMillis: Long = 86400000L

  private val SelectRequest: String =
    "SELECT id, from_id, to_id, status FROM contact_requests WHERE id = ?"
  private val SelectPending: String =
    "SELECT id, from_id, to_id, status FROM contact_requests " +
      "WHERE from_id = ? AND to_id = ? AND status = 'pending'"
  private val SelectContact: String =
    "SELECT 1 FROM contacts WHERE account_low = ? AND account_high = ?"
  private val InsertRequest: String =
    "INSERT INTO contact_requests(id, from_id, to_id, status) VALUES (?, ?, ?, 'pending')"
  private val InsertSend: String =
    "INSERT INTO contact_request_sends(from_id, sent_at) VALUES (?, ?)"
  private val CountSends: String =
    "SELECT COUNT(*) FROM contact_request_sends WHERE from_id = ? AND sent_at > ?"
  private val InsertContact: String =
    "INSERT INTO contacts(account_low, account_high) VALUES (?, ?)"
  private val DeletePending: String =
    "DELETE FROM contact_requests WHERE status = 'pending' AND " +
      "((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))"
  private val DeclineRequest: String =
    "UPDATE contact_requests SET status = 'declined' WHERE id = ? AND status = 'pending'"
  private val DeleteContact: String =
    "DELETE FROM contacts WHERE account_low = ? AND account_high = ?"
  private val SelectCards: String =
    "SELECT other.id, other.handle, other.display_name FROM contacts " +
      "JOIN accounts AS other ON other.id = CASE WHEN contacts.account_low = ? " +
      "THEN contacts.account_high ELSE contacts.account_low END " +
      "WHERE contacts.account_low = ? OR contacts.account_high = ? " +
      "ORDER BY other.handle, other.id"
  private val SelectRequests: String =
    "SELECT r.id, r.from_id, r.to_id, r.status, sender.handle, sender.display_name " +
      "FROM contact_requests AS r JOIN accounts AS sender ON sender.id = r.from_id " +
      "WHERE r.from_id = ? OR r.to_id = ? ORDER BY r.id"

  private def storedRequest(sql: Sql, draft: NewRequest): Either[ContactRefusal, ContactRequest] =
    if paired(sql, draft.fromId, draft.toId) then Left(ContactRefusal.Conflict(ContactRefusal.AlreadyContacts))
    else
      pending(sql, draft.fromId, draft.toId) match
        case Some(existing) => Right(existing)
        case None => createRequest(sql, draft)

  private def createRequest(sql: Sql, draft: NewRequest): Either[ContactRefusal, ContactRequest] =
    if sendCount(sql, draft.fromId, draft.nowMillis) >= DailyCap then Left(ContactRefusal.Limited)
    else
      insertRequest(sql, draft)
      Right(ContactRequest(draft.requestId, draft.fromId, draft.toId, RequestStatus.Pending))

  private def acceptLoaded(
    sql: Sql,
    accountId: AccountId,
    loaded: Option[ContactRequest],
  ): Either[ContactRefusal, ContactRequest] =
    loaded match
      case None => Left(ContactRefusal.Denied)
      case Some(request) if request.toId != accountId => Left(ContactRefusal.Denied)
      case Some(request) => acceptPending(sql, request)

  private def acceptPending(sql: Sql, request: ContactRequest): Either[ContactRefusal, ContactRequest] =
    request.status match
      case RequestStatus.Declined => Left(ContactRefusal.Invalid(ContactRefusal.InvalidRequest))
      case RequestStatus.Pending =>
        insertPair(sql, request.fromId, request.toId)
        deletePending(sql, request.fromId, request.toId)
        Right(request)

  private def declineLoaded(
    sql: Sql,
    accountId: AccountId,
    loaded: Option[ContactRequest],
  ): Either[ContactRefusal, ContactRequest] =
    loaded match
      case None => Left(ContactRefusal.Denied)
      case Some(request) if request.toId != accountId => Left(ContactRefusal.Denied)
      case Some(request) => Right(markDeclined(sql, request))

  private def markDeclined(sql: Sql, request: ContactRequest): ContactRequest =
    request.status match
      case RequestStatus.Declined => request
      case RequestStatus.Pending =>
        sql.update(DeclineRequest, statement => statement.setString(1, request.id))
        request.copy(status = RequestStatus.Declined)

  private def deleteContact(accountId: AccountId, otherId: AccountId): Either[ContactRefusal, Unit] =
    val deleted = store.transact(sql => deletePair(sql, accountId, otherId))
    if deleted == 1 then Right(()) else Left(ContactRefusal.Invalid(ContactRefusal.InvalidRequest))

  private def paired(sql: Sql, left: AccountId, right: AccountId): Boolean =
    val pair = ordered(left, right)
    sql.query(SelectContact, statement => bindPair(statement, pair), hasRow)

  private def pending(sql: Sql, fromId: AccountId, toId: AccountId): Option[ContactRequest] =
    sql.query(SelectPending, statement => bindDirection(statement, fromId, toId), readRequest)

  private def load(sql: Sql, requestId: String): Option[ContactRequest] =
    sql.query(SelectRequest, statement => statement.setString(1, requestId), readRequest)

  private def sendCount(sql: Sql, fromId: AccountId, nowMillis: Long): Long =
    sql.query(CountSends, statement => bindCount(statement, fromId, nowMillis), readCount)

  private def insertRequest(sql: Sql, draft: NewRequest): Unit =
    sql.update(InsertRequest, statement => bindInsert(statement, draft))
    sql.update(InsertSend, statement => bindSend(statement, draft.fromId, draft.nowMillis))
    ()

  private def insertPair(sql: Sql, left: AccountId, right: AccountId): Unit =
    val pair = ordered(left, right)
    sql.update(InsertContact, statement => bindPair(statement, pair))
    ()

  private def deletePending(sql: Sql, left: AccountId, right: AccountId): Unit =
    sql.update(DeletePending, statement => bindEither(statement, left, right))
    ()

  private def deletePair(sql: Sql, left: AccountId, right: AccountId): Int =
    val pair = ordered(left, right)
    sql.update(DeleteContact, statement => bindPair(statement, pair))

  private def ordered(left: AccountId, right: AccountId): AccountPair =
    if left.text < right.text then new AccountPair(left.text, right.text)
    else new AccountPair(right.text, left.text)

  private def bindPair(statement: PreparedStatement, pair: AccountPair): Unit =
    statement.setString(1, pair.low)
    statement.setString(2, pair.high)

  private def bindDirection(statement: PreparedStatement, fromId: AccountId, toId: AccountId): Unit =
    statement.setString(1, fromId.text)
    statement.setString(2, toId.text)

  private def bindInsert(statement: PreparedStatement, draft: NewRequest): Unit =
    statement.setString(1, draft.requestId)
    statement.setString(2, draft.fromId.text)
    statement.setString(3, draft.toId.text)

  private def bindSend(statement: PreparedStatement, fromId: AccountId, nowMillis: Long): Unit =
    statement.setString(1, fromId.text)
    statement.setLong(2, nowMillis)

  private def bindCount(statement: PreparedStatement, fromId: AccountId, nowMillis: Long): Unit =
    statement.setString(1, fromId.text)
    statement.setLong(2, nowMillis - DayMillis)

  private def bindEither(statement: PreparedStatement, left: AccountId, right: AccountId): Unit =
    statement.setString(1, left.text)
    statement.setString(2, right.text)
    statement.setString(3, right.text)
    statement.setString(4, left.text)

  private def readRequest(rows: ResultSet): Option[ContactRequest] =
    if !rows.next() then None else Some(requestFrom(rows))

  private def requestFrom(rows: ResultSet): ContactRequest =
    ContactRequest(
      rows.getString(1),
      AccountId(rows.getString(2)),
      AccountId(rows.getString(3)),
      storedStatus(rows.getString(4)),
    )

  private def storedStatus(stored: String): RequestStatus =
    stored match
      case "pending" => RequestStatus.Pending
      case "declined" => RequestStatus.Declined
      case _ => throw IllegalStateException("Unknown contact request status.")

  private def readCount(rows: ResultSet): Long =
    if rows.next() then rows.getLong(1) else 0L

  private def hasRow(rows: ResultSet): Boolean =
    rows.next()

  private def bindThree(statement: PreparedStatement, accountId: AccountId): Unit =
    statement.setString(1, accountId.text)
    statement.setString(2, accountId.text)
    statement.setString(3, accountId.text)

  private def bindTwo(statement: PreparedStatement, accountId: AccountId): Unit =
    statement.setString(1, accountId.text)
    statement.setString(2, accountId.text)

  private def collectCards(rows: ResultSet): Vector[AccountCard] =
    reverseCards(rows, Nil).reverse.toVector

  @tailrec
  private def reverseCards(rows: ResultSet, found: List[AccountCard]): List[AccountCard] =
    if !rows.next() then found else reverseCards(rows, cardFrom(rows) :: found)

  private def cardFrom(rows: ResultSet): AccountCard =
    AccountCard(AccountId(rows.getString(1)), rows.getString(2), rows.getString(3))

  private def collectRequests(rows: ResultSet): Vector[ListedRequest] =
    reverseRequests(rows, Nil).reverse.toVector

  @tailrec
  private def reverseRequests(rows: ResultSet, found: List[ListedRequest]): List[ListedRequest] =
    if !rows.next() then found else reverseRequests(rows, requestRow(rows) :: found)

  private def requestRow(rows: ResultSet): ListedRequest =
    ListedRequest(requestFrom(rows), rows.getString(5), rows.getString(6))

  private final class NewRequest(
    val fromId: AccountId,
    val toId: AccountId,
    val requestId: String,
    val nowMillis: Long,
  )

  private final class AccountPair(val low: String, val high: String)

private[contact] final case class ListedRequest(
  request: ContactRequest,
  handle: String,
  displayName: String,
)
