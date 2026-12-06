# Full-text search uses SQLite FTS5

Accepted on 2026-12-05. The measurements are in `tasks/round3-spike-search.md`. No OpenSearch, Meilisearch, or second search service was added.

## Context

A member needs to search the rooms they belong to now, and one room, including messages that are not in the browser cache. The server is one process and one SQLite file. sqlite-jdbc 3.54.1.0 reports SQLite 3.54.1 compiled with FTS5. `message_sequence` already stops SQLite from reusing a message rowid after a delete. Nothing in the server runs `VACUUM`.

The spike loaded 1,000,000 messages in 2,000 rooms on Node's SQLite 3.54.1, which is the same version. The index was `unicode61 remove_diacritics 2` with `prefix='2 3'`. Rebuild took 6,526.63 ms on tmpfs. File growth was 176.52 bytes per message on top of a `search_text` column that, in the spike, was a copy of `body`. Warm p95 was 28.66 ms for a room query (budget 100 ms) and 37.18 ms for all rooms with the membership join (budget 200 ms). `EXPLAIN QUERY PLAN` started at the FTS index in both shapes. A trigram index on 50,000 messages was 1.77 times the unicode61 growth per message and was not measured at one million rows. `cafe` matched `café` on unicode61. A mid-word `len` matched only on trigram.

## Decision

1. **FTS5 in the same database.** `messages.search_text` is plain text computed in `SearchText` when the message is written: markdown markers dropped, link text kept, URLs reduced to their host. `messages_fts` is an external-content table on `messages.rowid` with `tokenize='unicode61 remove_diacritics 2', prefix='2 3'`. `file_names_fts` indexes `message_files.original_name` the same way. `AFTER INSERT` and `AFTER DELETE` triggers keep each index in step. There is no `AFTER UPDATE` trigger. Startup backfill writes `search_text` and the FTS row itself, in batches, and records progress in `search_backfill`. A trigram index is not created.
2. **The server builds every `MATCH` expression.** The client sends plain words. `SearchQuery` quotes each term, doubles an embedded quote, and adds a prefix star only to the last term. Bounds are 2 to 200 characters, at most 10 terms, 50 hits a page, and 500 hits in total (`hasMore` is false at the cap). Filters are `roomId`, `authorId`, `has=file`, `before`, `after`, and `sort=relevance|recent`.
3. **Authorization is current membership, in the same statement.** Both arms of the query join `memberships` on the caller's account id. A `roomId` the caller does not belong to is 403 before that query. File-name snippets are loaded only for message ids that query already returned.
4. **Highlights are not HTML.** `snippet()` is called with U+0002 and U+0003. Those two characters are stripped from stored message text, so they cannot appear except as markers. The JSON value is the marked plain text. The client splits on the markers and renders `<mark>` in React. It does not parse the snippet as HTML.
5. **A separate rate limit and a statement interrupt.** Message search uses `RateLimits.messageSearches`, 30 per minute per account. That is not the account-search bucket. The query runs under a SQLite progress handler that interrupts at 2 seconds. sqlite-jdbc's query timeout only changes `busy_timeout`, so it is not used for this. An interrupt answers 503.
6. **Jump to a hit.** `GET /api/rooms/{id}/messages?around={messageId}` returns the anchor with 25 messages on each side, plus `hasOlder` and `hasNewer`. The client can hold that window without downloading the gap. The open room also scans its cached messages in a worker, with the same lower-case and accent folding, and replaces those hits when the server answers.
7. **Do not `VACUUM`.** External-content FTS and the delta cursor both use the message rowid. `message_sequence` stops reuse after a delete. `VACUUM` can still renumber rowids. Housekeeping only runs `PRAGMA wal_checkpoint(TRUNCATE)`.

## Alternatives considered

1. **OpenSearch or Meilisearch.** Either would be a second service and a second copy of the log. The spike met the latency budget inside SQLite. Rejected for this version. The HTTP shape can sit in front of another engine later if one database is no longer enough.
2. **Indexing the raw markdown.** Syntax would match, and link URLs would be searchable in full. `SearchText` keeps the words a person typed and the host of a link. Rejected.
3. **A trigram tokenizer in the first index.** It finds substrings and would help CJK. On the 50,000-row sample it cost 1.77 times the unicode61 index, not the threefold guess, but it was not measured at one million rows and accent folding on trigram was not measured. Rejected until a measured need exists.
4. **Letting the client send FTS syntax.** A quote, a star, or `NEAR` would change the query or make it fail. The server quotes every term. Rejected.
5. **Sharing the account-search rate limit.** That bucket is 30 per minute for `GET /api/accounts`. Message search on the same bucket would starve people search. Rejected.

## Consequences

1. New and backfilled messages are findable by a word, a prefix, and an accent-free spelling. A deleted message leaves the index through the delete trigger. Call rows are indexed too. Their text is the mode word, `voice` or `video`.
2. The spike's column plus index was 2.72 times the body payload, because `search_text` was a copy of `body`. Real messages store stripped text, so both the column and the index should be smaller. That was not re-measured. The shipped query is a union of the two FTS tables plus filters and a group, which the spike did not time. Do not treat 28.66 ms and 37.18 ms as the latency of `GET /api/search`.
3. A search never returns a room the caller does not belong to now. It can return a message the caller could already read. Leaving the room removes it from later searches. A cached copy can remain on the device until that room's cache is dropped.
4. Snippet markers in a body are removed before the body is stored. A body that is only those two characters is rejected.
5. `VACUUM` without an index rebuild would break this index and the read cursors. Operators must not run it by hand.
