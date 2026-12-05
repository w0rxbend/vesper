package com.worxbend.vesper

import java.nio.file.Path
import java.sql.Connection
import java.sql.DriverManager
import java.sql.SQLException
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * SQLite access with one writer connection and a small pool of read-only connections.
 *
 * SQLite allows one writer at a time. In WAL mode readers do not block the writer
 * and the writer does not block readers, so reads (session lookups, membership
 * checks, message pages) run in parallel on their own connections while writes
 * queue on the single writer.
 *
 * Every method here blocks on JDBC. Callers must run on the database dispatcher
 * (see Database), never on a Pekko default-dispatcher thread.
 */
final class Store private (writer: Connection, readers: ArrayBlockingQueue[Connection], all: Vector[Connection]):

  /** Runs `work` in one write transaction on the writer connection. */
  def transact[A](work: Sql => A): A =
    writer.synchronized {
      Store.inTransaction(writer, work)
    }

  /**
   * Runs `work` on a read-only connection. The connection is in a transaction for
   * the duration of `work`, so all statements see one consistent snapshot.
   * The connection refuses writes (`PRAGMA query_only`).
   */
  def read[A](work: Sql => A): A =
    val reader = borrow()
    try Store.inTransaction(reader, work)
    finally readers.put(reader)

  /**
   * Copies the whole WAL into the database and truncates the WAL file to zero
   * bytes. Readers that run all the time keep the automatic (passive) checkpoint
   * from ever resetting the WAL, so housekeeping calls this periodically. It may
   * wait up to the busy timeout for open read transactions to finish.
   */
  def checkpoint(): Unit =
    writer.synchronized {
      Store.execute(writer, "PRAGMA wal_checkpoint(TRUNCATE)")
    }

  /** Refreshes table statistics where SQLite judges them stale, so the planner keeps choosing good plans. */
  def optimize(): Unit =
    writer.synchronized {
      Store.execute(writer, "PRAGMA optimize")
    }

  /**
   * Like `optimize`, but checks every table, not only those this connection has
   * queried. Run it at startup: the writer has touched few tables by then, and a
   * table that grew since its last statistics (accounts after the first sign-ups)
   * would otherwise keep row counts so low that the planner scans it. The mask is
   * SQLite's documented setting for long-running applications.
   */
  def optimizeAllTables(): Unit =
    writer.synchronized {
      Store.execute(writer, "PRAGMA optimize = 0x10002")
    }

  /** Refreshes statistics, then closes every connection. All failures are reported, none stops the closing. */
  def close(): Unit =
    val optimizeFailure =
      try
        optimize()
        None
      catch case failure: SQLException => Some(failure)
    val failures = optimizeFailure.toVector ++ all.flatMap(connection => closeQuietly(connection))
    failures.headOption.foreach { first =>
      failures.drop(1).foreach(first.addSuppressed)
      throw first
    }

  private def borrow(): Connection =
    val reader = readers.poll(Store.BorrowWaitSeconds, TimeUnit.SECONDS)
    if reader == null then throw SQLException("No read connection became free in time.")
    else reader

  private def closeQuietly(connection: Connection): Option[SQLException] =
    try
      connection.synchronized(connection.close())
      None
    catch case failure: SQLException => Some(failure)

object Store:
  private val BusyTimeoutMillis: Int = 5000
  private val BorrowWaitSeconds: Long = 10L
  private val JournalSizeLimitBytes: Long = 64L * 1024L * 1024L

  def open(path: Path, readerCount: Int): Store =
    require(readerCount >= 1, "A store needs at least one read connection.")
    val writer = connect(path)
    val opened = scala.collection.mutable.ArrayBuffer(writer)
    try
      enableForeignKeys(writer)
      enableWal(writer)
      execute(writer, "PRAGMA synchronous = NORMAL")
      // After a checkpoint resets the WAL, truncate it back to 64 MiB at most.
      execute(writer, "PRAGMA journal_size_limit = " + JournalSizeLimitBytes)
      val readers = new ArrayBlockingQueue[Connection](readerCount)
      (1 to readerCount).foreach { _ =>
        val reader = connect(path)
        opened += reader
        execute(reader, "PRAGMA query_only = ON")
        readers.add(reader)
      }
      new Store(writer, readers, opened.toVector)
    catch
      case failure: Exception =>
        opened.foreach(connection => suppressClose(connection, failure))
        throw failure

  // Every abrupt exit rolls back, errors included: turning autocommit back on in the
  // middle of a transaction makes sqlite-jdbc COMMIT it, which would keep half the work.
  private def inTransaction[A](connection: Connection, work: Sql => A): A =
    connection.setAutoCommit(false)
    try
      val completed = work(new Sql(connection))
      connection.commit()
      completed
    catch
      case failure: Throwable =>
        rollback(connection, failure)
        throw failure
    finally connection.setAutoCommit(true)

  private def connect(path: Path): Connection =
    val connection = DriverManager.getConnection("jdbc:sqlite:" + path.toAbsolutePath)
    try
      execute(connection, "PRAGMA busy_timeout = " + BusyTimeoutMillis)
      connection
    catch
      case failure: Exception =>
        suppressClose(connection, failure)
        throw failure

  private def enableForeignKeys(connection: Connection): Unit =
    execute(connection, "PRAGMA foreign_keys = ON")
    // Foreign keys are per connection and off unless set. Fail start if the driver ignored it.
    requirePragma(connection, "PRAGMA foreign_keys", "1")

  private def enableWal(connection: Connection): Unit =
    requirePragma(connection, "PRAGMA journal_mode = WAL", "wal")

  private def execute(connection: Connection, sql: String): Unit =
    val statement = connection.createStatement()
    try statement.execute(sql)
    finally statement.close()

  private def requirePragma(connection: Connection, sql: String, expected: String): Unit =
    val statement = connection.createStatement()
    try
      val rows = statement.executeQuery(sql)
      try
        if !rows.next() then throw IllegalStateException(sql + " returned no row")
        val actual = rows.getString(1)
        if actual != expected then throw IllegalStateException(sql + " returned " + actual)
      finally rows.close()
    finally statement.close()

  private def rollback(connection: Connection, failure: Throwable): Unit =
    try connection.rollback()
    catch case rollbackFailure: SQLException => failure.addSuppressed(rollbackFailure)

  private def suppressClose(connection: Connection, failure: Exception): Unit =
    try connection.close()
    catch case closeFailure: SQLException => failure.addSuppressed(closeFailure)
