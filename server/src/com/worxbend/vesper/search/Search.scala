package com.worxbend.vesper.search

import java.sql.PreparedStatement
import java.sql.ResultSet

import scala.annotation.tailrec

import org.sqlite.SQLiteErrorCode
import org.sqlite.SQLiteException

import com.worxbend.vesper.Sql
import com.worxbend.vesper.Store
import com.worxbend.vesper.account.AccountId
import com.worxbend.vesper.file.FileId
import com.worxbend.vesper.message.MessageId
import com.worxbend.vesper.room.RoomId

/**
 * Full-text search over messages and file names in rooms the account belongs to now.
 * Membership is joined in the same statement. The caller builds the MATCH expression.
 */
final class Search(store: Store, statementTimeoutMillis: Long):
  def search(accountId: AccountId, request: SearchRequest): Either[SearchRefusal, SearchPage] =
    try store.read(sql => sql.withinMillis(statementTimeoutMillis)(searchOnce(sql, accountId, request)))
    catch case failure: SQLiteException if isInterrupt(failure) => Left(SearchRefusal.TimedOut)

  private def isInterrupt(failure: SQLiteException): Boolean =
    failure.getResultCode == SQLiteErrorCode.SQLITE_INTERRUPT

  private def searchOnce(
    sql: Sql,
    accountId: AccountId,
    request: SearchRequest,
  ): Either[SearchRefusal, SearchPage] =
    request.roomId match
      case Some(roomId) if !isMember(sql, roomId, accountId) => Left(SearchRefusal.Denied)
      case _ => Right(loadPage(sql, accountId, request))

  private def loadPage(sql: Sql, accountId: AccountId, request: SearchRequest): SearchPage =
    if request.offset >= Search.MaxHits then SearchPage(Vector.empty, false)
    else readPage(sql, accountId, request)

  private def readPage(sql: Sql, accountId: AccountId, request: SearchRequest): SearchPage =
    val limit = math.min(Search.PageSize, Search.MaxHits - request.offset)
    val fetched = fetch(sql, accountId, request, limit + 1)
    val page = fetched.take(limit)
    val hasMore = fetched.length > limit && request.offset + limit < Search.MaxHits
    SearchPage(attach(sql, request.matchExpression, page), hasMore)

  private def fetch(sql: Sql, accountId: AccountId, request: SearchRequest, limit: Int): Vector[SearchHit] =
    sql.query(hitsSql(request.sort), statement => bindHits(statement, accountId, request, limit), readHits)

  private def hitsSql(sort: SearchSort): String =
    HitsPrefix + orderBy(sort) + HitsSuffix

  private def orderBy(sort: SearchSort): String =
    sort match
      case SearchSort.Relevance => RelevanceOrder
      case SearchSort.Recent => RecentOrder

  private def bindHits(
    statement: PreparedStatement,
    accountId: AccountId,
    request: SearchRequest,
    limit: Int,
  ): Unit =
    val binding = new Bind(statement, accountId, request)
    val afterFile = binding.file(binding.body(1))
    statement.setInt(afterFile, limit)
    statement.setInt(afterFile + 1, request.offset)

  private def readHits(rows: ResultSet): Vector[SearchHit] =
    readHitRows(rows, Nil).reverse.toVector

  @tailrec
  private def readHitRows(rows: ResultSet, loaded: List[SearchHit]): List[SearchHit] =
    if !rows.next() then loaded
    else readHitRows(rows, hitFrom(rows) :: loaded)

  private def hitFrom(rows: ResultSet): SearchHit =
    SearchHit(
      MessageId(rows.getString(1)),
      RoomId(rows.getString(2)),
      rows.getString(3),
      AccountId(rows.getString(4)),
      rows.getString(5),
      rows.getString(6),
      rows.getString(7),
      rows.getLong(8),
      textOrEmpty(rows, 9),
      Vector.empty,
    )

  private def attach(sql: Sql, matchExpression: String, hits: Vector[SearchHit]): Vector[SearchHit] =
    if hits.isEmpty then hits
    else withFiles(hits, fileHits(sql, matchExpression, hits.map(_.messageId)))

  private def withFiles(hits: Vector[SearchHit], files: Vector[FileHit]): Vector[SearchHit] =
    hits.map(hit => hit.copy(files = files.filter(_.messageId == hit.messageId)))

  private def fileHits(sql: Sql, matchExpression: String, messageIds: Vector[MessageId]): Vector[FileHit] =
    val statementSql = FileHitPrefix + marks(messageIds.length) + FileHitSuffix
    sql.query(statementSql, statement => bindFiles(statement, matchExpression, messageIds), readFiles)

  private def marks(count: Int): String =
    List.fill(count)("?").mkString(",")

  private def bindFiles(
    statement: PreparedStatement,
    matchExpression: String,
    messageIds: Vector[MessageId],
  ): Unit =
    statement.setString(1, Search.SnippetStart)
    statement.setString(2, Search.SnippetEnd)
    statement.setString(3, Search.Ellipsis)
    statement.setString(4, matchExpression)
    bindIds(statement, 5, messageIds)

  @tailrec
  private def bindIds(statement: PreparedStatement, index: Int, messageIds: Vector[MessageId]): Unit =
    if messageIds.isEmpty then ()
    else
      statement.setString(index, messageIds.head.text)
      bindIds(statement, index + 1, messageIds.tail)

  private def readFiles(rows: ResultSet): Vector[FileHit] =
    readFileRows(rows, Nil).reverse.toVector

  @tailrec
  private def readFileRows(rows: ResultSet, loaded: List[FileHit]): List[FileHit] =
    if !rows.next() then loaded
    else readFileRows(rows, fileFrom(rows) :: loaded)

  private def fileFrom(rows: ResultSet): FileHit =
    FileHit(MessageId(rows.getString(1)), FileId(rows.getString(2)), rows.getString(3), textOrEmpty(rows, 4))

  private def textOrEmpty(rows: ResultSet, column: Int): String =
    Option(rows.getString(column)).getOrElse("")

  private def isMember(sql: Sql, roomId: RoomId, accountId: AccountId): Boolean =
    sql.query(SelectMember, statement => bindMember(statement, roomId, accountId), hasRow)

  private def bindMember(statement: PreparedStatement, roomId: RoomId, accountId: AccountId): Unit =
    statement.setString(1, roomId.text)
    statement.setString(2, accountId.text)

  private def hasRow(rows: ResultSet): Boolean =
    rows.next()

  private val BodySnippet: String =
    "snippet(messages_fts, 0, ?, ?, ?, " + Search.SnippetTokens + ") AS body_snippet"

  private val MatchAndFilters: String =
    "MATCH ? AND (? = 0 OR m.room_id = ?) AND (? = 0 OR m.author_id = ?) " +
      "AND (? = 0 OR m.created_at < ?) AND (? = 0 OR m.created_at > ?) " +
      "AND (? = 0 OR EXISTS (SELECT 1 FROM message_files mf WHERE mf.message_id = m.id)) "

  private val BodyFrom: String =
    "SELECT m.rowid AS message_rowid, bm25(messages_fts) AS rank, " + BodySnippet + " " +
      "FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid " +
      "JOIN memberships mem ON mem.room_id = m.room_id AND mem.account_id = ? " +
      "WHERE messages_fts " + MatchAndFilters

  private val FileFrom: String =
    "SELECT m.rowid, bm25(file_names_fts), NULL FROM file_names_fts " +
      "JOIN message_files f ON f.rowid = file_names_fts.rowid " +
      "JOIN messages m ON m.id = f.message_id " +
      "JOIN memberships mem ON mem.room_id = m.room_id AND mem.account_id = ? " +
      "WHERE file_names_fts " + MatchAndFilters

  private val HitsPrefix: String =
    "SELECT m.id, m.room_id, r.name, m.author_id, a.handle, a.display_name, m.kind, m.created_at, " +
      "MAX(src.body_snippet) AS body_snippet FROM (" + BodyFrom + "UNION ALL " + FileFrom + ") src " +
      "JOIN messages m ON m.rowid = src.message_rowid JOIN rooms r ON r.id = m.room_id " +
      "JOIN accounts a ON a.id = m.author_id GROUP BY m.rowid "

  private val RelevanceOrder: String = "ORDER BY MIN(src.rank) ASC, m.rowid ASC"
  private val RecentOrder: String = "ORDER BY m.created_at DESC, m.rowid DESC"
  private val HitsSuffix: String = " LIMIT ? OFFSET ?"

  private val FileSnippet: String =
    "snippet(file_names_fts, 0, ?, ?, ?, " + Search.SnippetTokens + ")"

  private val FileHitPrefix: String =
    "SELECT f.message_id, f.id, f.original_name, " + FileSnippet + " FROM file_names_fts " +
      "JOIN message_files f ON f.rowid = file_names_fts.rowid " +
      "WHERE file_names_fts MATCH ? AND f.message_id IN ("

  private val FileHitSuffix: String = ") ORDER BY f.rowid"

  private val SelectMember: String =
    "SELECT 1 FROM memberships WHERE room_id = ? AND account_id = ?"

  private val BoundsWidth: Int = 9
  private val FilterWidth: Int = 2 + BoundsWidth

  private final class Bind(statement: PreparedStatement, accountId: AccountId, request: SearchRequest):
    def body(index: Int): Int =
      statement.setString(index, Search.SnippetStart)
      statement.setString(index + 1, Search.SnippetEnd)
      statement.setString(index + 2, Search.Ellipsis)
      filters(index + 3)

    def file(index: Int): Int =
      filters(index)

    def filters(index: Int): Int =
      statement.setString(index, accountId.text)
      statement.setString(index + 1, request.matchExpression)
      bindText(index + 2, request.roomId.map(_.text))
      bindText(index + 4, request.authorId.map(_.text))
      bindMillis(index + 6, request.beforeMillis)
      bindMillis(index + 8, request.afterMillis)
      statement.setInt(index + 10, if request.hasFile then 1 else 0)
      index + FilterWidth

    def bindText(index: Int, text: Option[String]): Unit =
      statement.setInt(index, if text.isDefined then 1 else 0)
      statement.setString(index + 1, text.getOrElse(""))

    def bindMillis(index: Int, millis: Option[Long]): Unit =
      statement.setInt(index, if millis.isDefined then 1 else 0)
      statement.setLong(index + 1, millis.getOrElse(0L))

object Search:
  val PageSize: Int = 50
  val MaxHits: Int = 500
  val StatementTimeoutMillis: Long = 2000L
  val SnippetTokens: Int = 12
  val SnippetStart: String = "\u0002"
  val SnippetEnd: String = "\u0003"
  val Ellipsis: String = "\u2026"
