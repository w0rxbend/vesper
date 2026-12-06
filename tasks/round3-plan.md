# Implementation plan: round 3 — full-text search and files of any size

Status: proposed, not started. Written 2026-12-05. This file is the plan and the task list for
round 3. It does not replace `tasks/plan.md` or `tasks/todo.md`, which belong to the first build.
Terms are in `GLOSSARY.md`; the current system is described in `README.md`, `docs/pekko.md` and
ADRs 0005 to 0008.

## Overview

Two features:

1. **Full-text search** across every room the account belongs to, and inside one room, with
   filters (author, room, date, has file), highlighted snippets, and a jump to the message in its
   log, including messages that are not in the browser cache yet.
2. **Files of any size.** The 25 MB cap from ADR 0003 goes away. Files move from the local
   `files/` directory to S3-compatible object storage: MinIO in Docker for local runs, Oracle Cloud
   Infrastructure (OCI) Object Storage in production. Uploads are chunked, parallel and resumable
   across reloads and network drops. Downloads support HTTP ranges, so large videos seek and
   interrupted downloads resume. The type rules of ADR 0003 (no HTML, SVG or executables) stay.

## What exists today (facts this plan builds on)

- Messages live in SQLite table `messages` (`id TEXT PRIMARY KEY`, `body` markdown, `kind`,
  `created_at`). Rowids are never reused, because the `message_sequence` table keeps the last one
  even after deletes. Read markers and delta sync already depend on this.
- The bundled SQLite (sqlite-jdbc 3.54.1) has FTS5 with the `unicode61` and `trigram`
  tokenizers. A local check on 2026-12-05 confirmed word search, accent folding (`cafe` finds
  `café`), Cyrillic text, prefix queries (`intr*`), `snippet()` and `bm25()` ranking.
- Files: one request per file, at most 25 MB (`FileLimits.MaxFileBytes`). The size cap is also a
  `CHECK` constraint on `message_files.byte_size`. Bytes are streamed to `files/<id>.part`,
  sniffed, then renamed. Uploads also draw on a 1 GiB-per-day budget per account
  (`RateLimits.uploadBytes`). Downloads stream from disk through Pekko (`HttpEntity.fromPath`).
- The web client keeps up to 5,000 messages per room in IndexedDB (`web/src/lib/sync/roomSync.ts`)
  and sends files through the outbox (`web/src/lib/sync/outbox.ts`), one request per file.

## Architecture decisions

### Search

1. **SQLite FTS5, not a separate search engine.** At this scale (rooms of 8, one server), an
   index inside the same database file keeps writes and index in one transaction, needs no new
   service, and the check above shows it handles Latin, Cyrillic and accents. An external engine
   (OpenSearch, Meilisearch) can come later behind the same API if one database stops being
   enough.
2. **Index plain text, not markdown.** A new column `messages.search_text` holds the message text
   with markdown syntax removed (link text kept, URLs reduced to their host). It is computed in
   Scala when the message is written and backfilled once for existing rows.
3. **External-content FTS5 table** `messages_fts(search_text, content='messages',
   content_rowid='rowid', tokenize='unicode61 remove_diacritics 2', prefix='2 3')`, kept in step
   by `AFTER INSERT` and `AFTER DELETE` triggers. Snippets come from `snippet()`. A second small
   index `file_names_fts` covers `message_files.original_name`, so a search finds files by name.
   The `prefix` option makes "starts with" queries cheap. A trigram index for substring and CJK
   search is left out of the first version (it roughly triples index size); see Open questions.
4. **The server never accepts raw FTS5 syntax.** The client sends plain words, quoted phrases and
   filter fields; the server builds the `MATCH` expression itself, quoting every term and adding
   `*` only to the last one. This removes FTS syntax errors and query injection at the trust
   boundary. Bounds: query 2 to 200 characters, at most 10 terms, 50 results per page, a 2 s
   statement timeout, and a rate limit of 30 searches per minute per account.
5. **Authorization by current membership**, joined in the same SQL query: a search only ever
   returns messages from rooms the caller belongs to now. This matches what the caller can already
   read; anything else would leak.
6. **Highlights without HTML.** `snippet()` marks matches with the control characters U+0002 and
   U+0003, which cannot appear in stored text. The client splits on them and renders `<mark>`
   elements in React. No HTML is ever built from search results.
7. **Jump to any message.** A new `GET /api/rooms/{id}/messages?around={messageId}` returns the
   message with 25 before and 25 after. The client cache learns to hold separate "islands" of
   history per room and joins them when they meet, so jumping to a 2024 message does not mean
   downloading everything in between.
8. **Instant and offline results in the browser.** While the server answers, a Web Worker scans
   the cached messages of the room (or all cached rooms) with the same normalization (lower case,
   accents removed) and shows local hits at once. Server results replace them when they arrive. No
   search library is needed for 5,000 cached messages per room.

### Files

9. **A `BlobStore` interface with two implementations.** `LocalDiskBlobStore` wraps today's
   `FileDisk` (used by tests and as a fallback); `S3BlobStore` talks to any S3-compatible service.
   `message_files` gains `storage` (`disk` or `s3`) and `storage_key`, and loses the 25 MB `CHECK`
   (this needs a table rebuild migration, like the invites rebuild in round 2). Old files keep
   working from disk until the migration task copies them.
10. **One S3 client for MinIO and OCI:** AWS SDK for Java v2 (`software.amazon.awssdk:s3` with
    the URL-connection HTTP client, to avoid pulling in Netty), with a custom endpoint, path-style
    access and a fixed region. OCI exposes an S3 Compatibility API at
    `https://{namespace}.compat.objectstorage.{region}.oraclecloud.com` with Customer Secret Keys.
    Known pitfall: recent v2 SDKs add CRC32 checksums to every request by default, which
    S3-compatible services may reject. Set `requestChecksumCalculation(WHEN_REQUIRED)` and
    `responseChecksumValidation(WHEN_REQUIRED)` from the start.
11. **Multipart upload sessions owned by the server.** The browser never holds storage
    credentials. Flow:
    1. `POST /api/uploads` with room, name, size and declared type. The server checks membership,
       the name blocklist and the quota, creates the multipart upload in storage, stores a row in a
       new `uploads` table, and answers with an upload id and a part size.
    2. The client asks for part targets in batches and uploads 3 to 4 parts in parallel.
    3. `GET /api/uploads/{id}` lists the parts storage already has, so a reload or another device
       can resume.
    4. `POST /api/uploads/{id}/complete` makes the server complete the multipart upload, check the
       final size, read the first 4 KiB with a ranged GET, and sniff the type. A refused type
       deletes the object and answers 415. Only then is the file attached to its message and
       pushed to the room.
    5. `DELETE /api/uploads/{id}` aborts. A sweeper aborts sessions idle for more than 24 hours,
       and a bucket lifecycle rule aborts incomplete multipart uploads after 2 days as a second
       line.

    Part size adapts to the file: `max(8 MiB, ceil(size / 9,000))`, so the S3 limit of 10,000
    parts still covers the 5 TiB object maximum. "No size limit" in practice means the storage
    service's own maximum, 5 TiB per object on S3-compatible services.
12. **Two transfer modes, chosen per deployment** (`VESPER_UPLOAD_MODE=direct|proxy`):
    - `direct`: part targets are presigned `PUT` URLs (5 minute lifetime, bound to one key, part
      and upload). The browser sends bytes straight to MinIO or OCI and reads each part's `ETag`.
      This needs bucket CORS that allows the app origin, `PUT`, and exposes the `ETag` header.
    - `proxy`: part targets are `PUT /api/uploads/{id}/parts/{n}` on Vesper. Pekko streams each
      part (at most 64 MiB per request) to storage with `UploadPart`. The total size is still
      unlimited; only server bandwidth is spent.

    Both modes share every other step. This hedges the biggest unknown: whether OCI's S3
    Compatibility API supports the CORS rules and presigned part uploads a browser needs. Task 1
    settles it before anything is built on it.
13. **Downloads by redirect.** `GET /api/files/{id}` keeps the membership check, then answers
    `302` to a presigned `GET` URL (5 minute lifetime). The URL sets `response-content-disposition`
    (attachment except for previewable images, audio and video) and `response-content-type`, so
    storage serves the same safe headers Vesper does today. Ranges work natively. In `proxy` mode,
    or for disk files, Pekko streams the bytes itself with range support. A side benefit: user
    files come from the storage origin, not the app origin. The CSP gains that origin in
    `img-src`, `media-src` and (for `direct` uploads) `connect-src`.
14. **Quota instead of a size cap.** `VESPER_MAX_FILE_BYTES` (default `0`, meaning no limit beyond
    storage) and `VESPER_ACCOUNT_QUOTA_BYTES` (default `0`, meaning unlimited; see Open questions)
    replace the fixed cap. The per-day byte budget becomes configurable. The 10-files-per-message
    limit stays.
15. **The client upload manager lives outside the room screen.** It slices the `File` (never
    reads it whole into memory), keeps session state in IndexedDB keyed by a fingerprint (name,
    size, last-modified and the room), shows progress with pause, resume and cancel, keeps going
    while the user moves between rooms, and resumes after a reload as soon as the user picks the
    same file again (browsers do not keep file handles across reloads). The message is sent
    through the existing outbox and shows "uploading" attachments until each upload completes.
16. **Local runs:** `docker-compose.yml` gains a MinIO service and a one-shot init container that
    creates the bucket, sets CORS for `http://localhost:5173` and `http://127.0.0.1:5173`, and
    adds the lifecycle rule. MinIO is AGPL-licensed, which is fine for a local development
    service. If a pinned MinIO image is not available, SeaweedFS (Apache 2.0) or Garage are
    S3-compatible drop-ins, and nothing in Vesper depends on MinIO itself.

## Task list

Server paths like `file/FileRoutes.scala` are under `server/src/com/worxbend/vesper/`. Sizes: S is 1 to 2 files, M is 3 to 5 files. Every task also meets the standing definition of
done: `./mill --ticker false server.test` and `./mill server.compile` (with `-Werror`) pass,
`npm run check`, `npm test` and `npm run build` pass in `web/`, and `npm run e2e` stays green.

### Phase 0: settle the risky parts first

#### Task 1: Spike — S3-compatible storage on MinIO and OCI

**Description:** Prove each storage call Vesper needs, with a throwaway program, against MinIO in
Docker and against a real OCI bucket through the S3 Compatibility API. The calls: create, upload
and complete a multipart upload; a browser `PUT` of a part to a presigned URL with CORS and a
readable `ETag`; a presigned `GET` with `response-content-disposition`; a ranged `GET`; abort;
a lifecycle rule that aborts incomplete uploads. Record which calls work on OCI and pick the
upload mode.

**Acceptance criteria:**
- [ ] A table of every call above, with pass or fail on MinIO and on OCI
- [ ] A decision between `direct` and `proxy` upload mode for OCI, with the reason
- [ ] The SDK settings that work on both (endpoint form, path-style, region, checksum options)

**Verification:**
- [ ] The spike program runs green against MinIO from a clean `docker compose up`
- [ ] The same program runs against the OCI bucket with the results recorded
- [ ] Manual check: a 1 GiB file uploaded in parts from Chromium, downloaded, and its sha256 matches

**Dependencies:** None. Needs OCI access (see Open questions).

**Files likely touched:** `docs/adr/0009-object-storage-for-files.md` (draft),
scratch code outside the repo.

**Estimated scope:** M

#### Task 2: Spike — FTS5 size and speed at a million messages

**Description:** Seed a copy of the schema with 1,000,000 messages over 2,000 rooms (realistic
lengths, mixed languages), add `search_text` and `messages_fts`, and measure index build time,
file size growth, and query latency for room-scoped and all-rooms searches with the membership
join.

**Acceptance criteria:**
- [ ] Numbers recorded: build time, extra bytes per message, p50 and p95 for both query shapes
- [ ] Room-scoped p95 under 100 ms and all-rooms p95 under 200 ms, or a changed design if not
- [ ] `EXPLAIN QUERY PLAN` shows the FTS index drives the query, not a table scan

**Verification:**
- [ ] The seed and measure script is kept in `server/load/` and reruns with one command
- [ ] Manual check: the same queries with `trigram` tokenizer measured for the Open question

**Dependencies:** None

**Files likely touched:** `server/load/search-load.mjs` (new, next to `read-load.mjs`) or a Scala test-scope tool

**Estimated scope:** S

### Checkpoint: after Phase 0
- [ ] Upload mode for OCI decided and written in ADR 0009 (draft)
- [ ] Search latency budget confirmed or the design changed
- [ ] Human review before Phase 1

### Phase 1: full-text search

#### Task 3: Searchable text and the FTS index

**Description:** Add `messages.search_text`, computed from markdown when a message is written;
create `messages_fts` and `file_names_fts` with their triggers; backfill existing rows in batches
at startup with progress logging. Deleting a message removes it from the index through the
trigger.

**Acceptance criteria:**
- [ ] New and existing messages are found by a word, a prefix and an accent-free spelling
- [ ] A deleted message and a deleted file are no longer found
- [ ] The migration is additive, runs once, and an upgraded round 2 database starts cleanly

**Verification:**
- [ ] Tests: markdown-to-text cases, trigger behavior, backfill on a database with existing rows
- [ ] Manual check: startup log shows the backfill count on a copy of a real database

**Dependencies:** Task 2

**Files likely touched:** `message/MessageTables.scala`, `message/SearchText.scala` (new),
`message/Messages.scala`, `file/FileTables.scala`, `Schema.scala`

**Estimated scope:** M

#### Task 4: Search API

**Description:** `GET /api/search` with `q`, optional `roomId`, `authorId`, `has=file`,
`before`, `after`, `sort=relevance|recent`, `offset`. The server builds the FTS5 expression from
the words (quoted terms, last term prefixed), joins current membership, and returns hits with
room, author, time, kind, a snippet with U+0002/U+0003 markers, and file name hits. It enforces the
bounds and rate limit from decision 4.

**Acceptance criteria:**
- [ ] A non-member's messages never appear, for all-rooms and for a `roomId` they do not belong to (403 for the latter)
- [ ] Input with FTS5 operators or quotes is treated as plain words and never causes a 500
- [ ] Results page at 50 with a stable order, and stop at 500 total with `hasMore: false`

**Verification:**
- [ ] Tests: authorization, operator injection (`"`, `*`, `NEAR`, `-`, `:`), filters, paging, rate limit, timeout
- [ ] Manual check: Task 2's latency budget holds on the seeded database through the HTTP route

**Dependencies:** Task 3

**Files likely touched:** `search/SearchRoutes.scala`, `search/SearchQuery.scala`,
`search/Search.scala` (all new), `App.scala`, `http/RateLimits.scala`

**Estimated scope:** M

#### Task 5: Load history around a message

**Description:** Add `GET /api/rooms/{id}/messages?around={messageId}` (25 before, the message, 25
after, with `hasOlder` and `hasNewer`). In the client cache, let a room hold separate islands of
history that merge when they touch, and make the virtualized log open at a given message and
highlight it.

**Acceptance criteria:**
- [ ] Opening a message older than the cached range shows it in context without loading the gap
- [ ] Scrolling from the island toward the present loads the gap and joins the islands, with no duplicates
- [ ] Delta sync and read markers keep working with islands present

**Verification:**
- [ ] Server tests for `around` (authorization, unknown id, room mismatch, edges of history)
- [ ] Unit tests for island merge and eviction in `roomSync.test.ts`

**Dependencies:** None (can run in parallel with Tasks 3 and 4)

**Files likely touched:** `message/MessageRoutes.scala`, `message/Messages.scala`,
`web/src/lib/sync/roomSync.ts`, `web/src/features/room/RoomLog.tsx`, `web/src/features/room/logModel.ts`

**Estimated scope:** M

#### Task 6: Search inside a room

**Description:** Ctrl/Cmd+F in a room opens a search bar above the log: a query parser shared with
global search (`from:`, `has:file`, `before:`, `after:`, quoted phrases), local worker results at
once, server results after, a match counter, Enter / Shift+Enter to step through matches, and
highlighted matches in the log.

**Acceptance criteria:**
- [ ] Results appear from the cache before the server answers, and offline
- [ ] Stepping to a match outside the cache loads it with Task 5 and highlights it
- [ ] Full keyboard use, a live region announces the match count, and Escape restores focus

**Verification:**
- [ ] Unit tests: query parser, snippet marker rendering (no HTML), worker normalization
- [ ] Manual check: a 5,000-message room, search, step through 20 matches without jank

**Dependencies:** Tasks 4 and 5

**Files likely touched:** `web/src/lib/search/parseQuery.ts`, `web/src/lib/search/localSearch.worker.ts`,
`web/src/features/search/RoomSearchBar.tsx` (all new), `web/src/lib/api/client.ts`, `web/src/lib/api/schemas.ts`

**Estimated scope:** M

#### Task 7: Search across all rooms

**Description:** A search panel, opened from the quick switcher ("Search messages") or
Ctrl/Cmd+Shift+F, with filter chips (room, person, has file, date range), results grouped by room
with snippet, author and time, file hits as file cards, recent searches kept in IndexedDB, and a
click that opens the room at the message.

**Acceptance criteria:**
- [ ] Results grouped by room and sortable by relevance or date
- [ ] Recent searches are stored per account and removed on sign-out with the rest of the cache
- [ ] Works at 390 px wide as a full-screen sheet

**Verification:**
- [ ] Component tests for filter chips and keyboard navigation of results
- [ ] Manual check: three themes, phone and desktop

**Dependencies:** Task 6

**Files likely touched:** `web/src/features/search/SearchPanel.tsx`, `web/src/features/search/SearchResult.tsx` (new),
`web/src/features/switcher/QuickSwitcher.tsx`, `web/src/lib/store/db.ts`

**Estimated scope:** M

### Checkpoint: after Phase 1
- [ ] End-to-end test: Ada posts, Ben searches across rooms, opens the hit, and the log highlights it
- [ ] End-to-end test: a non-member never sees another room's message in results
- [ ] Human review before Phase 2

### Phase 2: files of any size

#### Task 8: BlobStore with the local disk behind it

**Description:** Introduce the `BlobStore` interface and move today's disk code behind
`LocalDiskBlobStore`. Rebuild `message_files` to add `storage` and `storage_key` and drop the size
`CHECK`. No behavior changes yet.

**Acceptance criteria:**
- [ ] Every existing file test passes unchanged
- [ ] An upgraded round 2 database keeps serving its files
- [ ] No code outside the file package touches paths on disk

**Verification:**
- [ ] Tests: migration on a database with round 2 rows, upload and download through the interface

**Dependencies:** None (can start during Phase 1)

**Files likely touched:** `file/BlobStore.scala` (new), `file/FileDisk.scala`, `file/Files.scala`,
`file/FileTables.scala`, `file/FileRoutes.scala`

**Estimated scope:** M

#### Task 9: S3BlobStore and MinIO for local runs

**Description:** Implement `S3BlobStore` with AWS SDK v2 using the settings Task 1 proved; add
configuration (`VESPER_STORAGE=disk|s3`, endpoint, region, bucket, key, secret, path-style,
upload mode); add MinIO and a bucket-init container to `docker-compose.yml` (bucket, CORS,
lifecycle); update `.env.example`.

**Acceptance criteria:**
- [ ] With `VESPER_STORAGE=s3` and MinIO up, a file round-trips through the interface
- [ ] The server refuses to start with `s3` storage and missing settings, naming the missing variable
- [ ] Storage credentials never reach the browser or the logs

**Verification:**
- [ ] Integration tests against a MinIO started by the test (skipped with a clear message when Docker is absent)
- [ ] Manual check: `docker compose up -d` from clean creates the bucket with CORS and lifecycle

**Dependencies:** Tasks 1 and 8

**Files likely touched:** `file/S3BlobStore.scala` (new), `AppConfig.scala`, `build.mill`,
`docker-compose.yml`, `.env.example`

**Estimated scope:** M

#### Task 10: Upload sessions API

**Description:** The `uploads` table and the routes from decision 11 (create, part targets in
both modes, list parts, complete with size check and sniffing, abort), the quota and byte budget
from decision 14, and the idle-session sweeper.

**Acceptance criteria:**
- [ ] A 10 GiB upload interrupted halfway resumes from the parts storage already has
- [ ] A refused type found at completion is deleted from storage and answered 415; nothing is attached
- [ ] Another account cannot list, sign, complete or abort someone else's session (403)

**Verification:**
- [ ] Tests: each route's authorization, offset and part number checks, quota exceeded, expiry, both modes against MinIO
- [ ] Manual check: abandoned sessions disappear from storage after the sweeper runs

**Dependencies:** Task 9

**Files likely touched:** `file/Uploads.scala`, `file/UploadRoutes.scala`, `file/UploadTables.scala` (new),
`http/RateLimits.scala`, `App.scala`

**Estimated scope:** M

#### Task 11: Downloads by presigned redirect

**Description:** `GET /api/files/{id}` checks membership, then redirects to a presigned `GET` with
the safe disposition and type, or streams with range support for disk files and `proxy` mode.
Update the server and Vite CSPs for the storage origin.

**Acceptance criteria:**
- [ ] A non-member gets 403 and never a URL
- [ ] HTML-looking or unknown files always download as attachments; previewable images, audio and video play inline
- [ ] A 4 GiB video seeks in the browser and an interrupted download resumes (range requests)

**Verification:**
- [ ] Tests: redirect headers, disposition rules, range on the disk path
- [ ] Manual check: CSP has no violations in the console for image, video and download

**Dependencies:** Task 9

**Files likely touched:** `file/FileRoutes.scala`, `server/src/com/worxbend/vesper/web/StaticSite.scala`, `web/vite.config.ts`

**Estimated scope:** S

#### Task 12: Upload manager in the browser

**Description:** Chunked parallel uploads from `File.slice`, session state in IndexedDB,
progress with pause, resume and cancel, retry with backoff per part, uploads that continue across
room changes, and the outbox sending the message with "uploading" attachments. Remove the 25 MB
client check.

**Acceptance criteria:**
- [ ] Memory stays flat while uploading a 10 GiB file (no whole-file reads)
- [ ] Going offline mid-upload and back resumes without re-sending finished parts
- [ ] After a reload, picking the same file again resumes the session

**Verification:**
- [ ] Unit tests: part planning, retry and backoff, fingerprint matching, outbox integration
- [ ] Manual check: two tabs, an upload in one, the progress shown in both

**Dependencies:** Task 10

**Files likely touched:** `web/src/lib/upload/uploadManager.ts`, `web/src/lib/upload/parts.ts` (new),
`web/src/lib/sync/outbox.ts`, `web/src/lib/files.ts`, `web/src/features/room/Composer.tsx`

**Estimated scope:** M

#### Task 13: Large media in the log

**Description:** Inline players for audio and video (allowed types decided in ADR 0009), no inline
preview for images above a size threshold (a file card instead), and upload progress and errors on
attachments in the log.

**Acceptance criteria:**
- [ ] mp4 and webm video and mp3, ogg and m4a audio play inline and seek
- [ ] Images over the threshold do not download until clicked
- [ ] Every attachment state (uploading, paused, failed, ready) is clear and keyboard-usable

**Verification:**
- [ ] Component tests for attachment states
- [ ] Manual check: three themes, phone and desktop

**Dependencies:** Tasks 11 and 12

**Files likely touched:** `web/src/features/room/MessageItem.tsx`, `web/src/features/room/Attachment.tsx` (new),
`file/FileSniff.scala`

**Estimated scope:** M

#### Task 14: Move existing files to object storage

**Description:** A one-shot, idempotent command copies every `disk` file to storage, verifies size
and sha256, flips the row to `s3`, and deletes the disk copy only after a verified copy.

**Acceptance criteria:**
- [ ] Running it twice changes nothing the second time
- [ ] An interrupted run leaves every file readable from disk or storage
- [ ] It reports counts and any file it could not move

**Verification:**
- [ ] Tests against MinIO with a mix of moved and unmoved rows and a simulated failure

**Dependencies:** Task 9

**Files likely touched:** `file/MoveToStorage.scala` (new), `App.scala` (a `--move-files` entry)

**Estimated scope:** S

### Checkpoint: after Phase 2
- [ ] End-to-end test: a 5 GiB sparse file uploads through MinIO, survives a page reload mid-way, and downloads with a matching sha256
- [ ] End-to-end test: a non-member gets 403 on download and on every upload route
- [ ] Human review before Phase 3

### Phase 3: production and records

#### Task 15: OCI deployment

**Description:** Document and script the OCI side: bucket, Customer Secret Key for the S3
Compatibility API, namespace and region endpoint, CORS (if `direct` mode), lifecycle rule for
incomplete uploads, and the Vesper settings. Add a startup self-check that the bucket is reachable
and writable.

**Acceptance criteria:**
- [ ] A clean OCI bucket set up from the doc passes the startup self-check
- [ ] Upload, download and resume work against OCI from a deployed instance

**Verification:**
- [ ] Manual check on OCI, recorded in the doc with date and results

**Dependencies:** Tasks 10 to 12

**Files likely touched:** `docs/deploy-oci.md` (new), `README.md`, `file/S3BlobStore.scala`

**Estimated scope:** S

#### Task 16: Decisions and review

**Description:** Finish ADR 0009 (object storage and files of any size, superseding the size part
of ADR 0003) and write ADR 0010 (full-text search). Run a security review (upload sessions,
presigned URLs, search authorization, CSP) and a performance review (search latency, upload
throughput, memory), and fix what they find.

**Acceptance criteria:**
- [ ] ADR 0003 states which parts are superseded and by what
- [ ] Every review finding is fixed or rejected with a reason in `docs/review-2026-12.md`

**Verification:**
- [ ] Full gates and the complete end-to-end suite pass after the fixes

**Dependencies:** Tasks 3 to 15

**Files likely touched:** `docs/adr/0003-attachment-bounds.md`, `docs/adr/0009-object-storage-for-files.md`,
`docs/adr/0010-full-text-search.md`, `docs/review-2026-12.md`

**Estimated scope:** M

### Checkpoint: complete
- [ ] All acceptance criteria met and the end-to-end suite green on local MinIO
- [ ] OCI verified from a deployed instance
- [ ] Human review before release

## Order and parallel work

```
Task 1 (storage spike) ─┬─> Task 9 ─┬─> Task 10 ─> Task 12 ─┐
Task 8 (BlobStore) ─────┘           ├─> Task 11 ────────────┼─> Task 13
                                    └─> Task 14             └─> Task 15 ─> Task 16
Task 2 (search spike) ─> Task 3 ─> Task 4 ─┐
Task 5 (around) ───────────────────────────┴─> Task 6 ─> Task 7 ──────────────> Task 16
```

The search track (Tasks 2 to 7) and the files track (Tasks 1 and 8 to 14) touch different code and
can run in parallel once Phase 0 is done. Within a track the tasks are sequential because they
share migrations and the client cache.

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| OCI's S3 Compatibility API lacks the CORS or presigned part uploads a browser needs | High | Task 1 tests it first; `proxy` mode keeps "any size" working through Pekko at the cost of server bandwidth |
| AWS SDK v2 default checksums rejected by MinIO or OCI | Medium | Set checksum calculation and validation to `WHEN_REQUIRED`; Task 1 confirms |
| Costs grow without a size cap (storage, egress) | Medium | Per-account quota and daily byte budget are configurable; downloads go straight from storage |
| FTS index and `search_text` roughly double the text part of the database | Medium | Task 2 measures it; plain text is smaller than markdown; trigram stays off |
| External-content FTS depends on stable rowids | Medium | `message_sequence` already prevents reuse; document that the database must never be `VACUUM`ed without an index rebuild |
| Cache islands break delta sync or read markers | Medium | Task 5 keeps them in one model with unit tests on merge and eviction before any UI uses them |
| Browsers drop file handles on reload | Low | Resume asks the user to pick the file again and matches it by fingerprint; finished parts are not re-sent |
| Presigned URLs leak through logs or referrers | Medium | 5 minute lifetime, one key and part per URL, `Referrer-Policy: no-referrer`, never logged |

## Open questions

1. OCI details for Task 1: which tenancy, region and bucket, and who creates the Customer Secret
   Key? Without access, Task 1 can only cover MinIO, and the upload mode for OCI stays unproven.
2. "No size limit" per user: should there be a per-account quota by default, or unlimited with
   only the operator's storage bill as the bound?
3. Substring and CJK search (the trigram index) in the first version, or later?
4. Should files be scanned for malware (for example ClamAV on completion) before they are shared?
5. Which audio and video types play inline? The proposal is mp4, webm, mp3, ogg and m4a.
6. Do thumbnails for large images and video matter now, or is a file card enough?
