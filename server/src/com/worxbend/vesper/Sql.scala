package com.worxbend.vesper

import java.sql.Connection
import java.sql.PreparedStatement
import java.sql.ResultSet

import org.sqlite.ProgressHandler

final class Sql private[vesper] (connection: Connection):
  def update(sql: String, bind: PreparedStatement => Unit): Int =
    val statement = connection.prepareStatement(sql)
    try
      bind(statement)
      statement.executeUpdate()
    finally statement.close()

  def query[A](sql: String, bind: PreparedStatement => Unit, read: ResultSet => A): A =
    val statement = connection.prepareStatement(sql)
    try
      bind(statement)
      val rows = statement.executeQuery()
      try read(rows)
      finally rows.close()
    finally statement.close()

  /**
   * Stops work that runs longer than `timeoutMillis`. sqlite-jdbc's
   * setQueryTimeout only changes busy_timeout, which is the lock wait, so this
   * uses the progress handler and sqlite3_interrupt instead.
   */
  def withinMillis[A](timeoutMillis: Long)(work: => A): A =
    val deadlineNanos = System.nanoTime() + timeoutMillis * Sql.NanosPerMilli
    ProgressHandler.setHandler(connection, Sql.OpcodesBetweenChecks, new Sql.Deadline(deadlineNanos))
    try work
    finally ProgressHandler.clearHandler(connection)

object Sql:
  private val NanosPerMilli: Long = 1000000L
  private val OpcodesBetweenChecks: Int = 1000

  private final class Deadline(deadlineNanos: Long) extends ProgressHandler:
    override protected def progress(): Int =
      if System.nanoTime() >= deadlineNanos then 1 else 0
