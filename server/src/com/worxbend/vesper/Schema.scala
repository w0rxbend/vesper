package com.worxbend.vesper

import scala.annotation.tailrec

/** Small helpers for additive schema changes on databases created by older builds. */
object Schema:
  /** Adds `column` to `table` unless it exists. Table and column names are code constants, never input. */
  def addColumnIfMissing(sql: Sql, table: String, column: String, definition: String): Unit =
    if !hasColumn(sql, table, column) then
      sql.update(s"ALTER TABLE $table ADD COLUMN $column $definition", _ => ())
      ()

  private def hasColumn(sql: Sql, table: String, column: String): Boolean =
    sql.query(s"PRAGMA table_info($table)", _ => (), rows => containsName(rows, column))

  @tailrec
  private def containsName(rows: java.sql.ResultSet, column: String): Boolean =
    if !rows.next() then false
    else if rows.getString("name") == column then true
    else containsName(rows, column)
