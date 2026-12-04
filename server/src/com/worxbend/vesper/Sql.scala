package com.worxbend.vesper

import java.sql.Connection
import java.sql.PreparedStatement
import java.sql.ResultSet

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
