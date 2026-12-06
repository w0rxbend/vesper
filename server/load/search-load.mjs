// FTS5 size and latency spike. Not part of the server.
//
// Usage: node server/load/search-load.mjs [messages] [rooms] [trigramMessages] [trigramRooms]
//
// Builds a temporary SQLite file (never vesper.sqlite) with the messages shape plus
// search_text and an external-content messages_fts index. Prints one JSON report.
// Trigram numbers are a sample for the open question. They are not a product index.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join } from "node:path";

const TargetMessages = 1_000_000;
const TargetRooms = 2_000;
const TrigramMessages = 50_000;
const TrigramRooms = 100;
const AccountCount = 256;
const MembersPerRoom = 8;
const MemberSpread = 3;
const NonMemberRoomSlot = 1;
const SampleCount = 100;
const WarmupCount = 10;
const BatchSize = 10_000;
const ProgressStride = 100_000;
const PageLimit = 50;
const RoomBudgetMs = 100;
const AllRoomsBudgetMs = 200;
const BusyTimeoutMillis = 5_000;
const JournalSizeLimitBytes = 64 * 1024 * 1024;
const CreatedAtOriginMillis = 1_700_000_000_000;
const CreatedAtStepMillis = 1_000;
const CallStride = 47;
const AccentStride = 40;
const CyrillicStride = 20;
const CjkStride = 30;
const FillerMinimum = 8;
const FillerSpread = 20;
const FillerStep = 13;
const MediumStride = 7;
const CommonWordCount = 41;
const MediumWordCount = 64;
const MinimumTermChars = 4;
const SubstringTerm = "len";
const SearcherAccount = 0;

const CommonWords = [
  "hello", "please", "today", "thanks", "meeting", "photo", "voice", "notes", "later", "morning",
  "evening", "friday", "monday", "update", "status", "review", "branch", "commit", "deploy", "server",
  "client", "socket", "invite", "member", "direct", "unread", "scroll", "thread", "reply", "pinned",
  "shared", "latest", "earlier", "someone", "anyone", "around", "before", "really", "weekly", "shipped",
  "agenda",
];

const MediumWords = [
  "shipping", "document", "keyboard", "battery", "network", "privacy", "storage", "message",
  "picture", "archive", "download", "upload", "preview", "snippet", "accent", "folder",
  "contact", "profile", "avatar", "session", "password", "handle", "display", "compose",
  "outbox", "marker", "island", "history", "window", "virtual", "highlight", "filter",
  "author", "range", "switcher", "theme", "mobile", "desktop", "latency", "budget",
  "column", "trigger", "backfill", "checksum", "bucket", "object", "presign", "redirect",
  "resume", "cancel", "progress", "fingerprint", "quota", "lifecycle", "region", "endpoint",
  "minute", "second", "number", "letter", "calendar", "absence", "tokenizer", "diacritic",
];

const FillerWords = [
  "the", "and", "for", "with", "this", "that", "from", "have", "just", "been",
  "were", "they", "your", "will", "what", "when", "then", "than", "into", "over",
  "some", "them", "only", "also", "back", "here", "there", "would", "could", "should",
  "still", "much", "more", "most", "such", "each", "other", "these", "those", "where",
  "which", "while", "their", "first", "next", "last", "same", "very", "well", "even",
  "make", "like", "know", "take", "come", "want", "look", "give", "time", "good",
  "many", "made", "went", "seen", "going", "being", "thing", "point", "little", "great",
];

const UnicodeFtsSql =
  "CREATE VIRTUAL TABLE messages_fts USING fts5(" +
  "search_text, content='messages', content_rowid='rowid', " +
  "tokenize='unicode61 remove_diacritics 2', prefix='2 3')";

const TrigramFtsSql =
  "CREATE VIRTUAL TABLE messages_fts USING fts5(" +
  "search_text, content='messages', content_rowid='rowid', tokenize='trigram')";

const InsertMessage =
  "INSERT INTO messages(" +
  "id, room_id, author_id, body, client_message_id, kind, created_at, search_text" +
  ") VALUES (?, ?, ?, ?, ?, ?, ?, ?)";

const RoomQuery =
  "SELECT messages.id, messages.room_id, " +
  "snippet(messages_fts, 0, char(2), char(3), '…', 12) AS snippet " +
  "FROM messages_fts " +
  "JOIN messages ON messages.rowid = messages_fts.rowid " +
  "WHERE messages_fts MATCH ? AND messages.room_id = ? " +
  "ORDER BY bm25(messages_fts) LIMIT ?";

const AllRoomsQuery =
  "SELECT messages.id, messages.room_id, " +
  "snippet(messages_fts, 0, char(2), char(3), '…', 12) AS snippet " +
  "FROM messages_fts " +
  "JOIN messages ON messages.rowid = messages_fts.rowid " +
  "JOIN memberships ON memberships.room_id = messages.room_id " +
  "WHERE messages_fts MATCH ? AND memberships.account_id = ? " +
  "ORDER BY bm25(messages_fts) LIMIT ?";

const PayloadSql =
  "SELECT sum(length(cast(body AS blob))) AS bodyBytes, " +
  "sum(length(cast(search_text AS blob))) AS searchTextBytes FROM messages";

const SchemaSql =
  "CREATE TABLE accounts (id TEXT PRIMARY KEY);" +
  "CREATE TABLE rooms (id TEXT PRIMARY KEY);" +
  "CREATE TABLE memberships (" +
  "room_id TEXT NOT NULL REFERENCES rooms(id), " +
  "account_id TEXT NOT NULL REFERENCES accounts(id), " +
  "PRIMARY KEY (room_id, account_id));" +
  "CREATE INDEX memberships_by_account ON memberships(account_id, room_id);" +
  "CREATE TABLE message_sequence (" +
  "id INTEGER PRIMARY KEY CHECK (id = 1), last INTEGER NOT NULL);" +
  "CREATE TABLE messages (" +
  "id TEXT PRIMARY KEY, " +
  "room_id TEXT NOT NULL REFERENCES rooms(id), " +
  "author_id TEXT NOT NULL REFERENCES accounts(id), " +
  "body TEXT NOT NULL, " +
  "client_message_id TEXT NOT NULL, " +
  "kind TEXT NOT NULL CHECK (kind IN ('text', 'call_started', 'call_ended')), " +
  "created_at INTEGER NOT NULL DEFAULT 0, " +
  "search_text TEXT NOT NULL, " +
  "UNIQUE (author_id, client_message_id));" +
  "CREATE INDEX messages_by_room ON messages(room_id);";

function assertLexicon() {
  if (CommonWords.length !== CommonWordCount) throw new Error(`common words ${CommonWords.length}`);
  if (MediumWords.length !== MediumWordCount) throw new Error(`medium words ${MediumWords.length}`);
  const terms = new Set();
  for (const word of CommonWords.concat(MediumWords)) {
    if (word.length < MinimumTermChars) throw new Error(`short term ${word}`);
    if (terms.has(word)) throw new Error(`duplicate term ${word}`);
    terms.add(word);
  }
  for (const word of FillerWords) {
    if (terms.has(word)) throw new Error(`filler repeats term ${word}`);
  }
}

function parseCount(raw, fallback, name) {
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${name} must be a positive integer`);
  return Number(raw);
}

function requireCoverage(messageCount, roomCount) {
  if (roomCount < 2) throw new Error("room count must be at least 2");
  if (messageCount < roomCount) throw new Error("message count must cover every room");
}

function fixedId(prefix, index) {
  return prefix + index.toString(16).padStart(31, "0");
}

function messageKind(index) {
  if (index % CallStride === 0) return "call_started";
  if (index % CallStride === 1) return "call_ended";
  return "text";
}

function callBody(index) {
  if (index % 2 === 0) return "voice";
  return "video";
}

function baseWords(index) {
  return [
    CommonWords[index % CommonWords.length],
    MediumWords[(index * MediumStride) % MediumWords.length],
  ];
}

function languageTokens(index, roomCount) {
  const tokens = [];
  if (index % AccentStride === 0) tokens.push("café");
  if (index % CyrillicStride === 0) tokens.push("привет");
  if (index % CjkStride === 0) tokens.push("検索します");
  if (index % roomCount === NonMemberRoomSlot) tokens.push("spikeonly");
  return tokens;
}

function plainText(index, roomCount) {
  const words = baseWords(index);
  const fillerCount = FillerMinimum + (index % FillerSpread);
  for (let slot = 0; slot < fillerCount; slot += 1) {
    words.push(FillerWords[(index + slot * FillerStep) % FillerWords.length]);
  }
  return words.concat(languageTokens(index, roomCount)).join(" ");
}

function messageText(index, roomCount, kind) {
  if (kind === "text") return plainText(index, roomCount);
  return callBody(index);
}

function messageValues(index, roomCount) {
  const room = index % roomCount;
  const authorSlot = index % MembersPerRoom;
  const author = (room * MemberSpread + authorSlot) % AccountCount;
  const id = fixedId("m", index);
  const kind = messageKind(index);
  const text = messageText(index, roomCount, kind);
  const createdAt = CreatedAtOriginMillis + index * CreatedAtStepMillis;
  return [id, fixedId("r", room), fixedId("a", author), text, id, kind, createdAt, text];
}

function pragmaValue(database, sql) {
  const row = database.prepare(sql).get();
  const values = Object.values(row);
  if (values.length !== 1) throw new Error(`${sql} returned ${values.length} values`);
  return `${values[0]}`;
}

function applyWriterPragmas(database) {
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA synchronous = NORMAL");
  database.exec(`PRAGMA busy_timeout = ${BusyTimeoutMillis}`);
  database.exec(`PRAGMA journal_size_limit = ${JournalSizeLimitBytes}`);
  if (pragmaValue(database, "PRAGMA foreign_keys") !== "1") throw new Error("foreign keys stayed off");
  if (pragmaValue(database, "PRAGMA journal_mode") !== "wal") throw new Error("journal mode is not wal");
}

function openWriter(path) {
  const database = new DatabaseSync(path);
  try {
    applyWriterPragmas(database);
    return database;
  } catch (failure) {
    database.close();
    throw failure;
  }
}

function openReader(path) {
  const database = new DatabaseSync(path);
  try {
    database.exec("PRAGMA query_only = ON");
    database.exec(`PRAGMA busy_timeout = ${BusyTimeoutMillis}`);
    if (pragmaValue(database, "PRAGMA query_only") !== "1") throw new Error("reader is not query_only");
    return database;
  } catch (failure) {
    database.close();
    throw failure;
  }
}

function fileSize(path) {
  try {
    return statSync(path).size;
  } catch (failure) {
    if (failure.code === "ENOENT") return 0;
    throw failure;
  }
}

function storedBytes(path) {
  return fileSize(path) + fileSize(`${path}-wal`) + fileSize(`${path}-shm`);
}

function checkpointBytes(database, path) {
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  return storedBytes(path);
}

function insertIds(database, sql, count, prefix) {
  const statement = database.prepare(sql);
  for (let index = 0; index < count; index += 1) statement.run(fixedId(prefix, index));
}

function insertMemberships(database, roomCount) {
  const statement = database.prepare("INSERT INTO memberships(room_id, account_id) VALUES (?, ?)");
  for (let room = 0; room < roomCount; room += 1) {
    for (let slot = 0; slot < MembersPerRoom; slot += 1) {
      const account = (room * MemberSpread + slot) % AccountCount;
      statement.run(fixedId("r", room), fixedId("a", account));
    }
  }
}

function insertParents(database, roomCount) {
  database.exec("BEGIN");
  try {
    insertIds(database, "INSERT INTO accounts(id) VALUES (?)", AccountCount, "a");
    insertIds(database, "INSERT INTO rooms(id) VALUES (?)", roomCount, "r");
    insertMemberships(database, roomCount);
    database.exec("COMMIT");
  } catch (failure) {
    database.exec("ROLLBACK");
    throw failure;
  }
}

function insertBatch(database, insert, range, roomCount) {
  database.exec("BEGIN");
  try {
    for (let index = range.start; index < range.end; index += 1) {
      insert.run(...messageValues(index, roomCount));
    }
    database.exec("COMMIT");
  } catch (failure) {
    database.exec("ROLLBACK");
    throw failure;
  }
}

function insertMessages(database, messageCount, roomCount) {
  const insert = database.prepare(InsertMessage);
  for (let start = 0; start < messageCount; start += BatchSize) {
    const end = Math.min(messageCount, start + BatchSize);
    insertBatch(database, insert, { start, end }, roomCount);
    if (end % ProgressStride === 0 || end === messageCount) console.error(`seeded ${end}`);
  }
}

function writeSequence(database) {
  // shortcut: sequence is set once after the bulk seed; upgrade when timing the per-insert advance
  database.exec(
    "INSERT INTO message_sequence(id, last) VALUES (1, (SELECT MAX(rowid) FROM messages))",
  );
}

function seed(database, messageCount, roomCount) {
  database.exec(SchemaSql);
  const started = performance.now();
  insertParents(database, roomCount);
  insertMessages(database, messageCount, roomCount);
  writeSequence(database);
  return performance.now() - started;
}

function pageStats(database) {
  return {
    pageSize: Number(pragmaValue(database, "PRAGMA page_size")),
    pageCount: Number(pragmaValue(database, "PRAGMA page_count")),
    freelistCount: Number(pragmaValue(database, "PRAGMA freelist_count")),
  };
}

function usedBytes(stats) {
  return (stats.pageCount - stats.freelistCount) * stats.pageSize;
}

function indexCorpus(database, path, createSql) {
  const beforeBytes = checkpointBytes(database, path);
  const beforePages = pageStats(database);
  console.error("rebuilding messages_fts");
  const started = performance.now();
  database.exec(createSql);
  database.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')");
  const buildMs = performance.now() - started;
  const optimizeStarted = performance.now();
  database.exec("PRAGMA optimize = 0x10002");
  const optimizeMs = performance.now() - optimizeStarted;
  const afterBytes = checkpointBytes(database, path);
  const afterPages = pageStats(database);
  return { beforeBytes, afterBytes, beforePages, afterPages, buildMs, optimizeMs };
}

function quotedTerm(term) {
  return `"${term.replaceAll('"', '""')}"`;
}

function matchExpression(terms) {
  const head = terms.slice(0, -1).map(quotedTerm);
  return [...head, `${quotedTerm(terms.at(-1))}*`].join(" ");
}

function queryTerms(ordinal) {
  const common = CommonWords[ordinal % CommonWords.length];
  const medium = MediumWords[(ordinal * 3) % MediumWords.length];
  const band = ordinal % 4;
  if (band === 0) return [common];
  if (band === 1) return [MediumWords[ordinal % MediumWords.length]];
  return [common, medium];
}

function sampleMillis(database, statement, args) {
  const started = performance.now();
  database.exec("BEGIN");
  try {
    statement.all(...args);
    database.exec("COMMIT");
  } catch (failure) {
    database.exec("ROLLBACK");
    throw failure;
  }
  return performance.now() - started;
}

function percentile(sorted, fraction) {
  if (sorted.length < 1) throw new Error("no samples");
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return sorted[index];
}

function roundMs(millis) {
  return Math.round(millis * 100) / 100;
}

function measure(database, statement, argList) {
  for (let index = 0; index < WarmupCount; index += 1) {
    sampleMillis(database, statement, argList[index % argList.length]);
  }
  const samples = [];
  for (let index = 0; index < SampleCount; index += 1) {
    samples.push(sampleMillis(database, statement, argList[index % argList.length]));
  }
  samples.sort((left, right) => left - right);
  return {
    p50Ms: roundMs(percentile(samples, 0.5)),
    p95Ms: roundMs(percentile(samples, 0.95)),
    maxMs: roundMs(samples.at(-1)),
  };
}

function measureShape(database, statement, argList) {
  const coldMs = sampleMillis(database, statement, argList[0]);
  return { coldMs: roundMs(coldMs), ...measure(database, statement, argList) };
}

function globalHits(database, match) {
  const row = database.prepare("SELECT count(*) AS hits FROM messages_fts WHERE messages_fts MATCH ?").get(match);
  return Number(row.hits);
}

function planText(database, sql, args) {
  return database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map((row) => row.detail).join("\n");
}

function ftsDrives(plan) {
  return plan.split("\n")[0].includes("messages_fts VIRTUAL TABLE INDEX");
}

function scansMessageTable(plan) {
  return plan.split("\n").some((line) => line === "SCAN messages" || line.startsWith("SCAN messages "));
}

function memberRoomIds(database, accountId) {
  return database.prepare(
    "SELECT room_id FROM memberships WHERE account_id = ? ORDER BY room_id",
  ).all(accountId).map((row) => row.room_id);
}

function roomArgs(rooms) {
  const args = [];
  for (let ordinal = 0; ordinal < SampleCount; ordinal += 1) {
    args.push([matchExpression(queryTerms(ordinal)), rooms[ordinal % rooms.length], PageLimit]);
  }
  return args;
}

function allRoomArgs(accountId) {
  const args = [];
  for (let ordinal = 0; ordinal < SampleCount; ordinal += 1) {
    args.push([matchExpression(queryTerms(ordinal)), accountId, PageLimit]);
  }
  return args;
}

function plansFor(database, roomArg, allArg) {
  const roomPlan = planText(database, RoomQuery, roomArg);
  const allRoomsPlan = planText(database, AllRoomsQuery, allArg);
  return {
    roomPlan,
    allRoomsPlan,
    ftsDrivesRoom: ftsDrives(roomPlan),
    ftsDrivesAllRooms: ftsDrives(allRoomsPlan),
    scansMessagesRoom: scansMessageTable(roomPlan),
    scansMessagesAllRooms: scansMessageTable(allRoomsPlan),
  };
}

function hitCounts(database) {
  const commonTerm = matchExpression(queryTerms(0));
  const twoTerm = matchExpression(queryTerms(2));
  return {
    commonTerm,
    commonTermHits: globalHits(database, commonTerm),
    twoTerm,
    twoTermHits: globalHits(database, twoTerm),
  };
}

function readReport(reader, accountId) {
  const rooms = memberRoomIds(reader, accountId);
  if (rooms.length < 1) throw new Error("account has no rooms");
  const roomArguments = roomArgs(rooms);
  const allArguments = allRoomArgs(accountId);
  return {
    memberRooms: rooms.length,
    room: measureShape(reader, reader.prepare(RoomQuery), roomArguments),
    allRooms: measureShape(reader, reader.prepare(AllRoomsQuery), allArguments),
    ...plansFor(reader, roomArguments[0], allArguments[0]),
    ...hitCounts(reader),
  };
}

function timedReport(path, accountId) {
  const reader = openReader(path);
  try {
    return readReport(reader, accountId);
  } finally {
    reader.close();
  }
}

function assertSnippet(database, accountId) {
  const found = database.prepare(
    "SELECT messages.room_id AS roomId FROM messages_fts " +
    "JOIN messages ON messages.rowid = messages_fts.rowid " +
    "JOIN memberships ON memberships.room_id = messages.room_id " +
    "WHERE messages_fts MATCH ? AND memberships.account_id = ? LIMIT 1",
  ).get('"hello"', accountId);
  if (found === undefined) throw new Error("no hello hit in a member room");
  const rows = database.prepare(RoomQuery).all('"hello"*', found.roomId, PageLimit);
  if (rows.length < 1) throw new Error("room query returned no hello hits");
  if (!rows[0].snippet.includes("\u0002") || !rows[0].snippet.includes("\u0003")) {
    throw new Error("snippet markers missing");
  }
}

function assertMembership(database, accountId) {
  const visible = database.prepare(AllRoomsQuery).all('"spikeonly"', accountId, PageLimit);
  const global = globalHits(database, '"spikeonly"');
  if (global < 1) throw new Error("spike token missing");
  if (visible.length !== 0) throw new Error("non-member room leaked into all-rooms search");
}

function assertSequence(database, messageCount) {
  const sequence = database.prepare("SELECT last FROM message_sequence WHERE id = 1").get();
  const maxRow = database.prepare("SELECT MAX(rowid) AS rowid FROM messages").get();
  if (Number(sequence.last) !== Number(maxRow.rowid)) throw new Error("message_sequence is behind max rowid");
  if (Number(maxRow.rowid) !== messageCount) throw new Error("rowids were not allocated 1..n");
}

function assertAccent(database) {
  if (globalHits(database, '"cafe"') < 1) throw new Error("cafe did not match café");
}

function assertUnicodeCorpus(database, accountId, messageCount) {
  assertAccent(database);
  assertMembership(database, accountId);
  assertSnippet(database, accountId);
  assertSequence(database, messageCount);
  if (globalHits(database, `"${SubstringTerm}"`) !== 0) throw new Error("unicode61 matched a mid-word substring");
}

function assertTrigramCorpus(database, accountId, messageCount) {
  assertMembership(database, accountId);
  assertSnippet(database, accountId);
  assertSequence(database, messageCount);
  if (globalHits(database, `"${SubstringTerm}"`) < 1) throw new Error("trigram missed a mid-word substring");
}

function payloadBytes(database) {
  const row = database.prepare(PayloadSql).get();
  return {
    bodyBytes: Number(row.bodyBytes),
    searchTextBytes: Number(row.searchTextBytes),
  };
}

function sqliteVersion(database) {
  return database.prepare("SELECT sqlite_version() AS version").get().version;
}

function withTempDatabase(work) {
  const directory = mkdtempSync(join(tmpdir(), "vesper-search-spike-"));
  const path = join(directory, "search.sqlite");
  try {
    return work(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function collectIndex(database, path, spec) {
  const seedMs = seed(database, spec.messageCount, spec.roomCount);
  const indexed = indexCorpus(database, path, spec.createSql);
  const accountId = fixedId("a", SearcherAccount);
  spec.check(database, accountId, spec.messageCount);
  return {
    version: sqliteVersion(database),
    seedMs,
    ...indexed,
    ...payloadBytes(database),
    queries: timedReport(path, accountId),
    substringHits: globalHits(database, `"${SubstringTerm}"`),
    messages: spec.messageCount,
    rooms: spec.roomCount,
  };
}

function openAndCollect(path, spec) {
  const database = openWriter(path);
  try {
    return collectIndex(database, path, spec);
  } finally {
    database.close();
  }
}

function measureIndex(spec) {
  requireCoverage(spec.messageCount, spec.roomCount);
  return withTempDatabase((path) => openAndCollect(path, spec));
}

function roundBytes(bytes) {
  return Math.round(bytes * 100) / 100;
}

function byteReport(indexed) {
  const extraBytes = indexed.afterBytes - indexed.beforeBytes;
  const logicalExtra = usedBytes(indexed.afterPages) - usedBytes(indexed.beforePages);
  return {
    bytesBeforeFts: indexed.beforeBytes,
    bytesAfterFts: indexed.afterBytes,
    extraBytes,
    extraBytesPerMessage: roundBytes(extraBytes / indexed.messages),
    logicalExtraBytes: logicalExtra,
    logicalExtraBytesPerMessage: roundBytes(logicalExtra / indexed.messages),
    freelistPages: indexed.afterPages.freelistCount,
    pageSize: indexed.afterPages.pageSize,
  };
}

function budgetHeld(queries) {
  return queries.room.p95Ms < RoomBudgetMs && queries.allRooms.p95Ms < AllRoomsBudgetMs;
}

function sizeSection(indexed) {
  return {
    sqliteVersion: indexed.version,
    messages: indexed.messages,
    rooms: indexed.rooms,
    seedMs: roundMs(indexed.seedMs),
    buildMs: roundMs(indexed.buildMs),
    optimizeMs: roundMs(indexed.optimizeMs),
    bodyBytes: indexed.bodyBytes,
    searchTextBytes: indexed.searchTextBytes,
    ...byteReport(indexed),
  };
}

function querySection(queries, substringHits) {
  return {
    memberRooms: queries.memberRooms,
    room: queries.room,
    allRooms: queries.allRooms,
    roomPlan: queries.roomPlan,
    allRoomsPlan: queries.allRoomsPlan,
    ftsDrivesRoom: queries.ftsDrivesRoom,
    ftsDrivesAllRooms: queries.ftsDrivesAllRooms,
    scansMessagesRoom: queries.scansMessagesRoom,
    scansMessagesAllRooms: queries.scansMessagesAllRooms,
    commonTerm: queries.commonTerm,
    commonTermHits: queries.commonTermHits,
    twoTerm: queries.twoTerm,
    twoTermHits: queries.twoTermHits,
    substringTerm: SubstringTerm,
    substringHits,
  };
}

function section(indexed) {
  return { ...sizeSection(indexed), ...querySection(indexed.queries, indexed.substringHits) };
}

function assemble(unicode, trigram) {
  return {
    measuredAt: new Date().toISOString(),
    node: process.version,
    cpus: cpus().length,
    totalMemoryBytes: totalmem(),
    databaseDirectory: tmpdir(),
    sampleCount: SampleCount,
    warmupCount: WarmupCount,
    pageLimit: PageLimit,
    roomBudgetMs: RoomBudgetMs,
    allRoomsBudgetMs: AllRoomsBudgetMs,
    budgetHeld: budgetHeld(unicode.queries),
    percentile: "sorted[floor(n * fraction)], same as server/load/read-load.mjs",
    queryMix: "25 one common term, 25 one medium term, 50 common plus medium; prefix star on the last term",
    unicode: section(unicode),
    trigram: section(trigram),
  };
}

function readCounts() {
  return {
    messageCount: parseCount(process.argv[2], TargetMessages, "message count"),
    roomCount: parseCount(process.argv[3], TargetRooms, "room count"),
    trigramMessages: parseCount(process.argv[4], TrigramMessages, "trigram messages"),
    trigramRooms: parseCount(process.argv[5], TrigramRooms, "trigram rooms"),
  };
}

function unicodeSpec(counts) {
  return {
    messageCount: counts.messageCount,
    roomCount: counts.roomCount,
    createSql: UnicodeFtsSql,
    check: assertUnicodeCorpus,
  };
}

function trigramSpec(counts) {
  return {
    messageCount: counts.trigramMessages,
    roomCount: counts.trigramRooms,
    createSql: TrigramFtsSql,
    check: assertTrigramCorpus,
  };
}

function main() {
  assertLexicon();
  const counts = readCounts();
  console.error(`unicode61 ${counts.messageCount} messages / ${counts.roomCount} rooms`);
  const unicode = measureIndex(unicodeSpec(counts));
  console.error(`trigram ${counts.trigramMessages} messages / ${counts.trigramRooms} rooms`);
  const trigram = measureIndex(trigramSpec(counts));
  console.log(JSON.stringify(assemble(unicode, trigram)));
}

try {
  main();
} catch (failure) {
  console.error(failure);
  process.exit(1);
}
