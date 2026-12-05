package com.worxbend.vesper

class StoreTests extends munit.FunSuite:
  test("an Error (not an Exception) thrown inside a transaction rolls the writes back"):
    val store = Store.open(TestKit.tempDatabase(), 1)
    try
      store.transact(sql => sql.update("CREATE TABLE notes (body TEXT NOT NULL)", _ => ()))
      intercept[SimulatedError] {
        store.transact { sql =>
          sql.update("INSERT INTO notes(body) VALUES ('half done')", _ => ())
          throw new SimulatedError
        }
      }
      val count = store.read(sql => sql.query("SELECT COUNT(*) FROM notes", _ => (), rows => { rows.next(); rows.getLong(1) }))
      assertEquals(count, 0L)
    finally store.close()

  test("a checkpoint truncates the write-ahead log"):
    val database = TestKit.tempDatabase()
    val store = Store.open(database, 1)
    try
      store.transact(sql => sql.update("CREATE TABLE notes (body TEXT NOT NULL)", _ => ()))
      store.transact(sql => sql.update("INSERT INTO notes(body) VALUES ('kept')", _ => ()))
      store.checkpoint()
      val wal = database.resolveSibling(database.getFileName.toString + "-wal")
      assertEquals(java.nio.file.Files.size(wal), 0L)
    finally store.close()

  // Statistics taken while a table was nearly empty make the room list scan the
  // accounts table for every room. A plain PRAGMA optimize leaves them stale.
  test("startup refreshes statistics of a table that grew since they were taken"):
    val database = TestKit.tempDatabase()
    App.listen(database, 0).stop()
    addAccounts(database, 1, 1)
    App.listen(database, 0).stop()
    addAccounts(database, 2, 221)
    App.listen(database, 0).stop()
    val store = Store.open(database, 1)
    try
      val counts = store.read(sql =>
        sql.query(
          "SELECT stat FROM sqlite_stat1 WHERE tbl = 'accounts'",
          _ => (),
          rows => Iterator.continually(rows).takeWhile(_.next()).map(_.getString(1).takeWhile(_ != ' ')).toSet,
        ),
      )
      assertEquals(counts, Set("221"))
    finally store.close()

  private def addAccounts(database: java.nio.file.Path, from: Int, to: Int): Unit =
    TestKit.execute(
      database,
      s"WITH RECURSIVE n(i) AS (SELECT $from UNION ALL SELECT i + 1 FROM n WHERE i < $to) " +
        "INSERT INTO accounts(id, email, password_hash, handle, display_name) " +
        "SELECT 'account-' || i, 'account' || i || '@example.com', 'unused', 'handle' || i, 'Name' FROM n",
    )

/** An Error that is not an Exception, as AssertionError or NotImplementedError would be. */
final class SimulatedError extends Error("simulated")
