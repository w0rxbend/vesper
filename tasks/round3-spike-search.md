# FTS5 spike

Measured 2026-12-05T13:40:30Z. Command: `node server/load/search-load.mjs` (defaults: 1,000,000 messages, 2,000 rooms, then a trigram sample of 50,000 messages over 100 rooms).

Node v26.13.1, SQLite 3.54.1 (`node:sqlite`), 16 CPUs, 67,337,056,256 bytes of RAM. The database file was on `/tmp` (tmpfs) and was deleted at the end of the run. Build time is memory-backed. Warm query time is CPU plus SQLite's default page cache, with the OS page cache warm.

**Budget held: yes.** No design change is required by this run.

| Query | Budget | Warm p50 | Warm p95 | Cold | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Room-scoped | 100 ms | 17.55 ms | 28.66 ms | 30.19 ms | 48.39 ms |
| All rooms, membership join | 200 ms | 21.52 ms | 37.18 ms | 35.99 ms | 61.23 ms |

Warm p95 is the budget number. Percentile is `sorted[floor(n * fraction)]` with n = 100, the same function as `server/load/read-load.mjs`. p50 is index 50. p95 is index 95.

## Corpus

1,000,000 messages, 2,000 rooms, 256 accounts, 8 members per room. The timed account is in 62 rooms. `messages` has the current columns plus `search_text TEXT NOT NULL`. `message_sequence.last` equals `max(rowid)` equals 1,000,000. Accounts and rooms are id-only parents so the foreign keys resolve. Memberships match the product table and `memberships_by_account`.

Text messages get one of 41 common words, one of 64 medium words, and 8 to 27 filler words. About 2 in 47 rows are calls (`voice` or `video`). Some rows also contain `café`, `привет`, or `検索します`. `search_text` is the same string as `body`. Markdown stripping is not in this spike, so the column is not smaller than the body.

Seed time 11,681.41 ms. That includes inserts. It does not include the FTS build.

The bulk seed sets `message_sequence` once at the end. It does not advance the sequence on every insert. The script does not `VACUUM`.

## Index build (unicode61)

```sql
CREATE VIRTUAL TABLE messages_fts USING fts5(
  search_text,
  content='messages',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2',
  prefix='2 3'
);
INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
```

Rebuild time 6,526.63 ms. `PRAGMA optimize = 0x10002` then took 214.32 ms and is not inside the rebuild time. Page size 4,096. Freelist after the build: 885 pages.

| | Bytes |
| --- | ---: |
| File before FTS, after checkpoint | 563,101,696 |
| File after FTS, after checkpoint | 739,622,912 |
| File growth | 176,521,216 |
| File growth per message | 176.52 |
| Logical growth (`(page_count - freelist) * page_size`) | 172,601,344 |
| Logical growth per message | 172.6 |
| `body` payload | 102,885,298 |
| `search_text` payload | 102,885,298 |

File growth is the FTS index on top of rows that already store `search_text`. `search_text` is another 102.89 bytes of payload per message, equal to `body` here. Index file growth is 1.72 times that payload (176,521,216 / 102,885,298). Column plus index add 279,406,514 bytes, which is 2.72 times the body payload. That is more than the plan's "roughly double the text" note. Markdown stripping is not applied; a shorter `search_text` would shrink both the column and the index.

## Queries

Each sample is `BEGIN`, the statement, and `COMMIT` on a second connection with `PRAGMA query_only = ON` and `busy_timeout` 5,000. Ten warmup runs, then 100 measured runs. The writer used WAL and `synchronous = NORMAL`. Limit 50. Snippet markers are `char(2)` and `char(3)`. Rank is `bm25`.

The mix is 25 one-term common queries, 25 one-term medium queries, and 50 two-term queries. The last term has a prefix star. Terms are quoted. Example common term `"hello"*` matches 23,353 rows. Example two-term `"today" "storage"*` matches 364 rows.

Room-scoped:

```sql
SELECT messages.id, messages.room_id,
  snippet(messages_fts, 0, char(2), char(3), '…', 12) AS snippet
FROM messages_fts
JOIN messages ON messages.rowid = messages_fts.rowid
WHERE messages_fts MATCH ? AND messages.room_id = ?
ORDER BY bm25(messages_fts) LIMIT ?
```

```text
SCAN messages_fts VIRTUAL TABLE INDEX 0:M1
SEARCH messages USING INTEGER PRIMARY KEY (rowid=?)
USE TEMP B-TREE FOR ORDER BY
```

All rooms:

```sql
SELECT messages.id, messages.room_id,
  snippet(messages_fts, 0, char(2), char(3), '…', 12) AS snippet
FROM messages_fts
JOIN messages ON messages.rowid = messages_fts.rowid
JOIN memberships ON memberships.room_id = messages.room_id
WHERE messages_fts MATCH ? AND memberships.account_id = ?
ORDER BY bm25(messages_fts) LIMIT ?
```

```text
SCAN messages_fts VIRTUAL TABLE INDEX 0:M1
SEARCH messages USING INTEGER PRIMARY KEY (rowid=?)
SEARCH memberships USING COVERING INDEX memberships_by_account (account_id=? AND room_id=?)
USE TEMP B-TREE FOR ORDER BY
```

The FTS index drives both plans. Neither plan scans `messages`. The room query filters `room_id` and does not join membership. The all-rooms query does. A self-check planted `spikeonly` only in a room the timed account is not in: the FTS table has those rows, and the all-rooms query returns none.

`cafe` matches `café`. A mid-word `len` (inside `calendar`) matches 0 rows on this unicode61 index.

## Trigram sample

Not a product index. Same messages shape and the same query text, on 50,000 messages and 100 rooms. The timed account is in 4 of those rooms. Tokenizer is `trigram` with no `prefix` option.

| | |
| --- | ---: |
| Seed | 331.06 ms |
| Rebuild | 338.81 ms |
| Optimize | 11.85 ms |
| File growth | 15,646,720 bytes |
| File growth per message | 312.93 |
| Logical growth per message | 301.55 |
| Room warm p50 / p95 | 1.36 ms / 2.74 ms |
| All-rooms warm p50 / p95 | 1.57 ms / 3.17 ms |
| `"hello"*` hits | 1,168 |
| `"today" "storage"*` hits | 17 |
| `"len"` hits | 747 |

Room plan and all-rooms plan both start with `SCAN messages_fts VIRTUAL TABLE INDEX 0:M1`, then the messages primary key. All-rooms then uses `memberships_by_account`. Neither scans `messages`.

These latencies are not comparable to the 1,000,000-row run. The size comparison is the extra bytes per message: trigram is 312.93 / 176.52 = 1.77 times the unicode61 index that has `prefix='2 3'`. This run does not show a 3x index. It also does not measure trigram at one million rows.

`"len"` hits 747 rows here and 0 rows on the unicode61 million-row index. That is the substring gap. Accent folding on trigram was not measured.

## Not measured

- The HTTP route and the Scala `Store` read pool.
- Per-insert `message_sequence` cost.
- A term that is in most messages.
- Build time on a disk instead of tmpfs.
- CJK query latency.
- Trigram at 1,000,000 rows, or trigram accent folding.
