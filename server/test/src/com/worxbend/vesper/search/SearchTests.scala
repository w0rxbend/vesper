package com.worxbend.vesper.search

import java.net.URLEncoder
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets

import org.sqlite.SQLiteErrorCode
import org.sqlite.SQLiteException

import com.worxbend.vesper.Store
import com.worxbend.vesper.TestKit

class SearchTests extends munit.FunSuite:
  override val munitTimeout: scala.concurrent.duration.Duration =
    scala.concurrent.duration.Duration(120, "s")

  test("a non-member never sees a message or a file name"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val roomId = server.groupRoom(ada, "Night Watch")
      val messageId = post(server, ada, roomId, "alpha zephyrword omega")
      server.execute(
        "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size) VALUES " +
          s"('file-1', '$messageId', 'secretledger-a.pdf', 'application/pdf', 12)",
        "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size) VALUES " +
          s"('file-2', '$messageId', 'secretledger-b.pdf', 'application/pdf', 12)",
      )

      assertEquals(ids(search(server, bea.cookie, "zephyrword")), Set.empty[String])
      assertEquals(ids(search(server, bea.cookie, "secretledger")), Set.empty[String])
      val forbidden = search(server, bea.cookie, "zephyrword", "&roomId=" + roomId)
      assertEquals(forbidden.statusCode(), 403, forbidden.body())
      assertEquals(ujson.read(forbidden.body())("error").str, "denied")

      val found = search(server, ada.cookie, "zeph")
      val body = ujson.read(assertOk(found))
      assertEquals(body("hasMore").bool, false)
      val hit = body("hits")(0)
      assertEquals(hit("id").str, messageId)
      assertEquals(hit("room")("id").str, roomId)
      assertEquals(hit("room")("name").str, "Night Watch")
      assertEquals(hit("author")("id").str, ada.id)
      assertEquals(hit("author")("handle").str, "ada")
      assertEquals(hit("author")("displayName").str, "Ada")
      assertEquals(hit("kind").str, "text")
      assert(hit("createdAt").num > 0)
      assert(hit("snippet").str.contains("\u0002zephyrword\u0003"))
      assert(!hit("snippet").str.contains("<b>"))
      assert(!hit("snippet").str.contains("<mark>"))
      assert(!found.body().contains("<b>"))
      assert(!found.body().contains("<mark>"))
      assertEquals(hit("files").arr.length, 0)

      val named = ujson.read(assertOk(search(server, ada.cookie, "secretledger")))
      assertEquals(named("hits").arr.length, 1)
      val fileHit = named("hits")(0)
      assertEquals(fileHit("id").str, messageId)
      assertEquals(fileHit("snippet").str, "")
      val files = fileHit("files").arr
      assertEquals(files.length, 2)
      assertEquals(files(0)("id").str, "file-1")
      assertEquals(files(0)("originalName").str, "secretledger-a.pdf")
      assert(files(0)("snippet").str.contains("\u0002secretledger\u0003"))
      assertEquals(files(1)("originalName").str, "secretledger-b.pdf")
      assert(!files(0)("snippet").str.contains("<b>"))

  test("FTS operators and quotes stay plain words"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Night Watch")
      val messageId = post(server, ada, roomId, "quoteword in the log")
      assertEquals(ids(search(server, ada.cookie, "\"quoteword\"")), Set(messageId))
      assertEquals(ids(search(server, ada.cookie, "quoteword\"")), Set(messageId))
      val hostile = Vector(
        "quoteword NEAR",
        "quoteword *",
        "quoteword -",
        "quoteword :",
        "quote\"word",
        "\"",
        "\"\"",
        "**",
        "NEAR(quoteword, 2)",
        "quoteword OR other",
        "search_text:quoteword",
      )
      hostile.foreach { query =>
        val response = search(server, ada.cookie, query)
        assert(response.statusCode() != 500, query + " -> " + response.statusCode() + " " + response.body())
      }

  test("filters keep room, author, file, and time"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val bea = server.register("bea")
      val shared = server.directRoom(ada, bea)
      val solo = server.groupRoom(ada, "Day Shift")
      val first = post(server, ada, shared, "filteralpha one")
      val second = post(server, bea, shared, "filteralpha two")
      val third = post(server, ada, solo, "filteralpha three")
      val fourth = post(server, ada, shared, "filteralpha four")
      server.execute(
        s"UPDATE messages SET created_at = 1000 WHERE id = '$first'",
        s"UPDATE messages SET created_at = 2000 WHERE id = '$second'",
        s"UPDATE messages SET created_at = 3000 WHERE id = '$third'",
        s"UPDATE messages SET created_at = 4000 WHERE id = '$fourth'",
        "INSERT INTO message_files(id, message_id, original_name, media_type, byte_size) VALUES " +
          s"('file-4', '$fourth', 'notes.pdf', 'application/pdf', 4)",
      )
      assertEquals(ids(search(server, ada.cookie, "filteralpha", "&roomId=" + shared)), Set(first, second, fourth))
      assertEquals(ids(search(server, ada.cookie, "filteralpha", "&authorId=" + ada.id)), Set(first, third, fourth))
      val nobody = "00000000-0000-4000-8000-000000000000"
      assertEquals(ids(search(server, ada.cookie, "filteralpha", "&authorId=" + nobody)), Set.empty[String])
      assertEquals(ids(search(server, ada.cookie, "filteralpha", "&has=file")), Set(fourth))
      val window = "&before=2500&after=1500"
      assertEquals(ids(search(server, ada.cookie, "filteralpha", window)), Set(second))
      assertEquals(ids(search(server, bea.cookie, "filteralpha")), Set(first, second, fourth))
      val denied = search(server, bea.cookie, "filteralpha", "&roomId=" + solo)
      assertEquals(denied.statusCode(), 403, denied.body())

  test("a page holds 50 hits and the next page holds the rest in the same order"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Pages")
      new Seed(roomId, ada.id, "pageword").insert(server, 60)
      val first = ujson.read(assertOk(search(server, ada.cookie, "pageword", "&sort=recent")))
      assertEquals(first("hasMore").bool, true)
      val hits = first("hits").arr
      assertEquals(hits.length, 50)
      assertEquals(hits(0)("createdAt").num.toLong, 60L)
      assertEquals(hits(49)("createdAt").num.toLong, 11L)
      val again = ujson.read(assertOk(search(server, ada.cookie, "pageword", "&sort=recent")))
      assertEquals(again("hits").arr.map(_("id").str), hits.map(_("id").str))
      val rest = ujson.read(assertOk(search(server, ada.cookie, "pageword", "&sort=recent&offset=50")))
      assertEquals(rest("hasMore").bool, false)
      assertEquals(rest("hits").arr.length, 10)
      assertEquals(rest("hits")(0)("createdAt").num.toLong, 10L)
      assertEquals(rest("hits")(9)("createdAt").num.toLong, 1L)

  test("search stops at 500 hits"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val roomId = server.groupRoom(ada, "Cap")
      new Seed(roomId, ada.id, "capword").insert(server, 501)
      val tail = ujson.read(assertOk(search(server, ada.cookie, "capword", "&sort=recent&offset=450")))
      assertEquals(tail("hasMore").bool, false)
      assertEquals(tail("hits").arr.length, 50)
      assertEquals(tail("hits")(0)("createdAt").num.toLong, 51L)
      assertEquals(tail("hits")(49)("createdAt").num.toLong, 2L)
      val stopped = ujson.read(assertOk(search(server, ada.cookie, "capword", "&sort=recent&offset=500")))
      assertEquals(stopped("hasMore").bool, false)
      assertEquals(stopped("hits").arr.length, 0)

  test("message search stops at 30 a minute and leaves account search alone"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      val responses = (1 to 30).map(_ => search(server, ada.cookie, "zz"))
      assert(responses.forall(_.statusCode() == 200))
      val limited = search(server, ada.cookie, "zz")
      assertEquals(limited.statusCode(), 429, limited.body())
      assertEquals(ujson.read(limited.body())("error").str, "limited")
      val people = server.get("/api/accounts?q=ada", ada.cookie)
      assertEquals(people.statusCode(), 200, people.body())

  test("a search outside the bounds is rejected"):
    TestKit.withServer: server =>
      val ada = server.register("ada")
      assertInvalid(search(server, ada.cookie, "a"))
      assertInvalid(search(server, ada.cookie, "a" * 201))
      val eleven = "one two three four five six seven eight nine ten eleven"
      assertInvalid(search(server, ada.cookie, eleven))
      assertInvalid(search(server, ada.cookie, "hello", "&offset=-1"))
      assertInvalid(search(server, ada.cookie, "hello", "&offset=501"))
      assertInvalid(search(server, ada.cookie, "hello", "&sort=rank"))
      assertInvalid(search(server, ada.cookie, "hello", "&has=files"))
      assertInvalid(search(server, ada.cookie, "hello", "&roomId=not-a-room"))
      assertInvalid(search(server, ada.cookie, "hello", "&authorId=not-an-account"))
      assertInvalid(search(server, ada.cookie, "hello", "&before=yesterday"))
      assertInvalid(search(server, ada.cookie, "hello", "&after=soon"))
      assertInvalid(server.get("/api/search", ada.cookie))

  test("search without a session is refused"):
    TestKit.withServer: server =>
      val response = server.get("/api/search?q=hello")
      assertEquals(response.statusCode(), 401, response.body())

  test("a search deadline interrupts the statement and keeps the connection usable"):
    val store = Store.open(TestKit.tempDatabase(), 1)
    try
      assert(interrupted(store))
      val after = store.read(sql => sql.query("SELECT 1", _ => (), readSingle))
      assertEquals(after, 1)
    finally store.close()

  private def interrupted(store: Store): Boolean =
    try
      store.read(sql => sql.withinMillis(0L)(sql.query(SlowCount, _ => (), readSingle)))
      false
    catch case failure: SQLiteException if failure.getResultCode == SQLiteErrorCode.SQLITE_INTERRUPT => true

  private def readSingle(rows: java.sql.ResultSet): Int =
    assert(rows.next())
    rows.getInt(1)

  private val SlowCount: String =
    "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c LIMIT 20000000) SELECT max(x) FROM c"

  private def post(server: TestKit.Server, member: TestKit.Member, roomId: String, body: String): String =
    val posted = server.postText(member, roomId, body)
    assertEquals(posted.statusCode(), 200, posted.body())
    ujson.read(posted.body())("id").str

  private def ids(response: HttpResponse[String]): Set[String] =
    ujson.read(assertOk(response))("hits").arr.map(_("id").str).toSet

  private def assertOk(response: HttpResponse[String]): String =
    assertEquals(response.statusCode(), 200, response.body())
    response.body()

  private def assertInvalid(response: HttpResponse[String]): Unit =
    assertEquals(response.statusCode(), 400, response.body())
    assertEquals(ujson.read(response.body())("error").str, "invalid")

  private def search(server: TestKit.Server, cookie: String, query: String): HttpResponse[String] =
    search(server, cookie, query, "")

  private def search(
    server: TestKit.Server,
    cookie: String,
    query: String,
    extra: String,
  ): HttpResponse[String] =
    val encoded = URLEncoder.encode(query, StandardCharsets.UTF_8)
    server.get("/api/search?q=" + encoded + extra, cookie)

  private final class Seed(roomId: String, authorId: String, word: String):
    def insert(server: TestKit.Server, count: Int): Unit =
      server.execute(insertSql(count))

    private def insertSql(count: Int): String =
      "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at, search_text) " +
        "SELECT '" + word + "-' || n, '" + roomId + "', '" + authorId + "', '" + word + "', '" + word +
        "-' || n, 'text', n, '" + word + "' FROM (WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL " +
        "SELECT n + 1 FROM c WHERE n < " + count + ") SELECT n FROM c)"
