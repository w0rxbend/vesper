package com.worxbend.vesper.message

import java.sql.DriverManager

import com.worxbend.vesper.TestKit

class DeletionPlanTests extends munit.FunSuite:
  private val SeededMessages = 5000

  test("the page's deletion-mark queries start from deletion_requests, not from every message in the room"):
    val database = TestKit.tempDatabase()
    com.worxbend.vesper.App.listen(database, 0).stop()
    val connection = DriverManager.getConnection("jdbc:sqlite:" + database.toAbsolutePath)
    try
      connection.setAutoCommit(false)
      val insert = connection.prepareStatement(
        "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) " +
          "VALUES (?, 'room-1', 'author-1', 'line', ?, 'text', ?)",
      )
      try
        (1 to SeededMessages).foreach { n =>
          insert.setString(1, s"message-$n")
          insert.setString(2, s"client-$n")
          insert.setLong(3, n.toLong)
          insert.addBatch()
        }
        insert.executeBatch()
      finally insert.close()
      connection.commit()
      val creatorPlan = firstPlanStep(connection, Deletions.SelectByCreatorPrefix, parameters = 3)
      val requesterPlan = firstPlanStep(connection, Deletions.SelectByRequesterPrefix, parameters = 4)
      assert(creatorPlan.startsWith("SEARCH d USING INDEX deletion_requests_one_pending"), creatorPlan)
      assert(requesterPlan.startsWith("SEARCH d USING INDEX deletion_requests_one_pending"), requesterPlan)
    finally connection.close()

  private def firstPlanStep(connection: java.sql.Connection, prefix: String, parameters: Int): String =
    val statement = connection.prepareStatement("EXPLAIN QUERY PLAN " + prefix + "?,?" + Deletions.IdListSuffix)
    try
      (1 to parameters).foreach(index => statement.setString(index, s"value-$index"))
      val rows = statement.executeQuery()
      try
        assert(rows.next())
        rows.getString("detail")
      finally rows.close()
    finally statement.close()
