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

/** An Error that is not an Exception, as AssertionError or NotImplementedError would be. */
final class SimulatedError extends Error("simulated")
