# Round 3 gaps

Written 2026-12-05 from the tree. No `tasks/round3-spike-*.md`, no `docs/adr/0009-object-storage-for-files.md`, and no `docs/adr/0010-full-text-search.md`. Nothing here is implemented.

The FTS claim in "What exists today" holds. `sqlite-jdbc` `3.54.1.0` reports `sqlite_version()` `3.54.1` and is compiled with `ENABLE_FTS5`. On that jar, `unicode61 remove_diacritics 2` makes `cafe` match `café`, a prefix star matches, `snippet()` accepts U+0002 and U+0003, `bm25()` returns a score, and `tokenize = 'trigram'` works. Node 26.13.1 `node:sqlite` is the same SQLite version with the same tokenizers. `message_sequence` is real and inserts take their rowid from it. No code runs `VACUUM`. Housekeeping runs `PRAGMA wal_checkpoint(TRUNCATE)` once a minute, which does not renumber rowids.

## Facts that differ from "What exists today"

1. `messages` is not just `id`, `body`, `kind`, `created_at`. `server/src/com/worxbend/vesper/message/MessageTables.scala` also has `room_id`, `author_id`, `client_message_id`, and `UNIQUE (author_id, client_message_id)`. `kind` is `CHECK (kind IN ('text', 'call_started', 'call_ended'))`. `created_at` is integer epoch millis. `body` is the raw markdown, at most 8000 characters (`MessageFields.MaxBodyChars`). Call rows store the mode word (`voice` or `video`) in `body`, not a sentence. There are three inserts in `Messages.scala`: text, `call_started`, and `call_ended`. All three allocate a rowid from `message_sequence`.

2. The 5,000-message cap is not in `web/src/lib/sync/roomSync.ts`. It is `ROOM_MESSAGE_CAP` in `web/src/lib/store/messageCache.ts`, next to `TOTAL_MESSAGE_BUDGET` of 60,000. `roomSync.ts` keeps one gap-free block that ends at `syncedThrough`. When the anchor is not stored it fetches a page and does not store it. The comment in `olderPage` says "without storing an island." `MessageCache.write` deletes the oldest rows in the `byRoom` index once a room exceeds the cap, and then sets `reachedStart` false. `olderThan` returns any stored older row. It does not notice a hole.

3. Uploads are not a free-standing one-request file API. The route is `POST /api/rooms/{roomId}/messages/{messageId}/files` with multipart field `file` (`FileRoutes.scala`). The message must already exist, must be `kind = 'text'`, and must belong to the uploader (`Files.scala` `InsertFile`). The cap is also `withSizeLimit(FileLimits.MaxRequestBytes)` (25 MB plus 1 MB) and a 5 minute `withRequestTimeout`. The client check is `FILE_LIMIT_BYTES` in `web/src/lib/files.ts`, used by `Composer.tsx`. The outbox in `web/src/lib/sync/outbox.ts` posts the message, then uploads files one at a time. `OutboxEntry.files` is `readonly File[]` stored in IndexedDB. `uploaded` is how many whole files finished, in order.

4. Bytes land in `files/<id>.part` and are renamed to `files/<id>` with no extension (`FileDisk.scala`). That directory is the sibling of the database file, shared with avatars (`Avatars.scala`, `AvatarRoutes.scala`). `App.scala` calls `disk.sweepStaged()` at startup, which deletes every `*.part` in that directory. The sniff window is the first 512 bytes (`PrefixBytes`), not 4 KiB. `FileSniff` returns only `image/png`, `image/jpeg`, `image/gif`, `image/webp`, or `application/octet-stream`. HTML, SVG, and script are refused. mp4, webm, mp3, ogg, and m4a are octet-stream.

5. Downloads are `200` with `HttpEntity.fromPath`, 8 KiB chunks, `Content-Disposition` from `ContentDisposition.scala`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'`. There is no `withRangeSupport`. Inline disposition is only the four image types. `server/test/src/com/worxbend/vesper/file/FileTests.scala` asserts status 200, `image/png`, `nosniff`, the filename, and the PNG bytes.

6. The daily byte budget is an in-memory `TokenBucket` of 1 GiB refilled over 24 hours (`RateLimits.uploadBytes`). It is not in SQLite and it resets on restart. `RateLimits.searches` is already a burst of 30 per minute, and `AccountSearchRoutes` spends it on `GET /api/accounts?q=`. `queryKeys.search` in `web/src/lib/api/client.ts` is the cache key for that people search (`web/src/features/people/people.tsx`).

7. Nothing stops U+0002 or U+0003 in a message body. `MessageFields.body` only checks length. The highlight contract is not true of stored text until something strips those two characters.

8. `docs/review-2026-12.md` is the rebuild and round 2 review. It is not an empty file waiting for Task 16.

9. `docker-compose.yml` is only LiveKit, `network_mode: host`. `App.main` ignores its arguments. `AppConfig.fromEnvironment` is the only env parser. Tests use `AppConfig.local`. Pekko's default body cap is 64 KiB and the default request timeout is 20 seconds (`server/resources/application.conf`). The upload route overrides both. `Store` has six read-only connections, `busy_timeout` of 5 seconds (lock wait, not query time), and no statement interrupt. A borrow that waits 10 seconds throws `SQLException`.

10. IndexedDB is version 1 (`web/src/lib/store/db.ts`). The only upgrade path deletes every store, including the outbox. Sign-out already deletes the whole account database (`deleteAccountDb`).

11. `Referrer-Policy: no-referrer` is already on every response (`RequestGuards.scala`) and on the Vite headers. Both CSPs already allow `worker-src 'self' blob:`. Page CSP is duplicated in `StaticSite.scala` and `web/vite.config.ts`.

## Defects that make a later task fail

1. **Task 5 cannot store an island in the current cache.** `RoomSync` is documented as one gap-free block and refuses to store a page whose anchor is missing. `MessageCache.write` drops the oldest rows, so a 51-message island in a full room is deleted on write. `olderThan` then treats the island as the next page and hides the hole. `useRoomMessages` is an infinite query that always starts at the newest page and only pages older (`web/src/features/room/useRoomMessages.ts`). `RoomLog` anchors the virtualizer to the end, scrolls to the end on first paint, and calls `useReadMarker` with the newest visible id while the reader is at the bottom (`web/src/app/reading.ts`). Read markers move forward by rowid and never move back (`ReadMarkers.scala`). Marking the newest row of an island marks the unread gap as read. `messageWindowSchema` strips unknown keys, so `hasOlder` and `hasNewer` never reach the client. The plan's Task 5 file list does not include `messageCache.ts`, `db.ts`, `useRoomMessages.ts`, `client.ts`, `schemas.ts`, or `reading.ts`. Tasks 6 and 7 jump through this same log.

2. **Task 3's column and triggers break existing inserts and miss the backfill.** These statements insert into `messages` without a `search_text` column: `web/e2e/large-log.spec.ts`, `server/test/src/com/worxbend/vesper/message/DeltaTests.scala`, `server/test/src/com/worxbend/vesper/message/DeletionPlanTests.scala`, and `server/test/src/com/worxbend/vesper/room/ReadMarkerTests.scala`. A `NOT NULL` column with no default fails them, and the e2e seed runs through Node while the server is open, so an `AFTER INSERT` trigger runs on that connection. An `AFTER INSERT` trigger does not see a backfill `UPDATE`. Decision 3 has no `AFTER UPDATE` trigger. Existing rows stay out of `messages_fts` unless the backfill writes the FTS table itself. Call inserts must set `search_text` too, or those rows are empty in the index. The markdown subset to strip lives only in `web/src/lib/markdown/parse.ts`. There is no server parser.

3. **Task 3 and Task 8 both rebuild `message_files` and the plan runs them in parallel.** `file_names_fts` with `content='message_files'` is dropped in effect when Task 8 rebuilds the table: SQLite drops the triggers with the table and does not preserve the implicit rowid. The invites rebuild in `RoomTables.allowDeclinedInvites` is the pattern, and it uses `Schema.tableDefinition` because `CREATE TABLE IF NOT EXISTS` will not change the `CHECK`. Nothing else references `message_files` (deletion requests reference `messages`). After the rebuild, file-name search stays empty until the FTS table and triggers are created again. `FileTables.scala` is on both task lists. `App.scala` is on Task 4, Task 9, Task 10, and Task 14.

4. **Task 10's upload API does not meet `Files.insert`, and the 10 GiB check exceeds the byte budget.** Create takes room, name, size, and type. It has no message id. Attach is `INSERT ... WHERE EXISTS` a text message by that author in that room. Complete cannot attach until the outbox has posted, and it must call the same `onStored` callback `FileRoutes` uses (`hub.shared` in `App.scala`) or other clients never get the `file` socket frame. `RateLimits.uploadBytes` refuses after 1 GiB. Task 10's 10 GiB resume and Task 12's 10 GiB upload both fail against that default. The plan makes the budget configurable and does not change the 1 GiB default. In-progress bytes are not in `message_files`, so a quota that only sums attached files does not count open sessions. A proxy part larger than 64 KiB, or slower than the 20 second default timeout, never reaches storage unless the part route sets `withSizeLimit` and `withRequestTimeout` the way `FileRoutes` does.

5. **Task 12's outbox stores the whole `File` and counts finished files.** `Outbox.add` writes `files: readonly File[]` into IndexedDB. A 10 GiB file is copied into the database, which breaks the flat-memory acceptance. `uploaded` means whole files finished in order. A reload resumes at the next file, not at the next part. The cross-tab drain lock serializes the whole outbox. Bumping `DB_VERSION` with the current upgrade deletes the outbox. Recent searches can live in the existing `kv` store without a version bump. Sign-out already deletes them if they are in that database.

6. **Task 11's inline audio and video cannot work with today's sniff, and a 302 drops the sandbox.** `FileSniff.isPreview` and `FileRoutes.bodyType` know four image types. An mp4 is stored as `application/octet-stream` and downloaded as an attachment. Task 11's acceptance says audio and video play inline. Task 13 is what lists `FileSniff.scala`. Disk downloads must keep status 200, `nosniff`, the disposition, and the bytes or `FileTests` fails. A presigned 302 cannot set `Content-Security-Policy: sandbox` on the storage response. S3 response overrides do not include that header. The disk and proxy paths can still send it. `snippet()` defaults to `<b>` and `</b>`. Task 4 must pass U+0002 and U+0003 or the hit contains HTML.

7. **Task 4 must not reuse `rateLimits.searches`.** That bucket is account search, 30 per minute, keyed by account id. Message search on the same bucket starves `GET /api/accounts?q=`. A new bucket is required. There is no query-time cancel. Setting `busy_timeout` to 2 seconds would also cut lock waits, including the WAL checkpoint. A `has=file` join to `message_files` multiplies hits. The membership index is `memberships(account_id, room_id)`.

8. **Task 14 must not walk the `files/` directory.** Avatars are files in that directory keyed by `accounts.avatar_file_id`, with no `message_files` row. Deleting every disk file removes avatars. `sweepStaged()` already deletes every `*.part` at startup, so a disk resume file cannot use that suffix across a restart.

9. **Task 16 must append to `docs/review-2026-12.md`, not replace it.** Replacing it deletes the rebuild and round 2 record.

## Real paths by task

Server paths are under `server/src/com/worxbend/vesper/` unless noted. The plan's paths that exist are confirmed below. Paths the plan omits are the ones that make the task fail if they stay untouched.

### Task 1

No repo code. Scratch stays outside the repo. Draft ADR is `docs/adr/0009-object-storage-for-files.md` (numbering already used through `docs/adr/0008-local-first-client-cache.md`). OCI is still an open question. This pass did not call MinIO or OCI.

### Task 2

`server/load/read-load.mjs` is an HTTP hammer against a live server. It does not create a schema. A seed beside it is fine: Node `node:sqlite` on this machine is SQLite 3.54.1 with FTS5. Measuring through `Store` still matters, because the server runs `PRAGMA optimize` and the membership join on a `query_only` connection. Keep the script off the server's live `vesper.sqlite`.

### Task 3

Plan paths that exist: `message/MessageTables.scala`, `message/Messages.scala`, `file/FileTables.scala`, `Schema.scala`. New: `message/SearchText.scala`.

Also: `message/MessageFields.scala` (strip U+0002 and U+0003), `web/src/lib/markdown/parse.ts` (the subset), `App.scala` `createTables` (backfill after both tables exist, before `optimizeAllTables`), `web/e2e/large-log.spec.ts`, `server/test/.../message/DeltaTests.scala`, `server/test/.../message/DeletionPlanTests.scala`, `server/test/.../room/ReadMarkerTests.scala`.

`search_text` needs a default so those inserts keep working. Backfill must fill `messages_fts` itself. Do not rebuild `message_files` here if Task 8 will drop it. Add the file-name triggers in a place Task 8's rebuild runs again.

### Task 4

New: `search/SearchRoutes.scala`, `search/SearchQuery.scala`, `search/Search.scala`. Plan paths that exist: `App.scala`, `http/RateLimits.scala`.

Also: `http/TokenBucket.scala`, `account/AccountSearchRoutes.scala` (do not share its bucket), `Store.scala` (no statement cancel today), `server/resources/application.conf` (read-pool size). Route is `GET /api/search`. `GET /api/accounts` stays the people search. Join `memberships` in the same statement. Quote every term. Prefix star only on the last term. Pass the two control characters to `snippet()`. Cap 50 per page. Do not return HTML.

### Task 5

Plan paths that exist: `message/MessageRoutes.scala`, `message/Messages.scala`, `web/src/lib/sync/roomSync.ts`, `web/src/features/room/RoomLog.tsx`, `web/src/features/room/logModel.ts`.

Also required: `web/src/lib/store/messageCache.ts`, `web/src/lib/store/db.ts`, `web/src/features/room/useRoomMessages.ts`, `web/src/lib/api/client.ts`, `web/src/lib/api/schemas.ts`, `web/src/lib/api/schemas.test.ts`, `web/src/lib/sync/roomSync.test.ts`, `web/src/app/reading.ts`, `web/src/app/roomLog.ts`.

`MessageRoutes.listed` only branches on `before` and `after`, and rejects both together. Any other key is ignored. `around` has to be its own branch and must reject a mix. Server order is `rowid`, not `created_at`. The client index is `[roomId, createdAt, id]`. Same-millisecond messages can disagree. Page size today is 50 (`Messages.PageLimit`). Around is 25 plus the row plus 25. `hasOlder` and `hasNewer` need schema fields. The read marker must not advance to an island that is not the live tail.

### Task 6

Plan paths: `web/src/lib/search/parseQuery.ts` (new), `web/src/lib/search/localSearch.worker.ts` (new), `web/src/features/search/RoomSearchBar.tsx` (new), `web/src/lib/api/client.ts`, `web/src/lib/api/schemas.ts`. All missing search files are new. `client.ts` and `schemas.ts` exist.

Also: `web/src/features/rooms/shortcuts.ts` (Ctrl/Cmd+K lives here; Ctrl/Cmd+F does not), `web/src/features/room/RoomPage.tsx`, `web/src/features/room/RoomLog.tsx`, `web/src/lib/markdown/parse.ts` for the same normalization. Worker CSP already allows a same-origin worker. Do not put message hits under `queryKeys.search`.

### Task 7

Plan paths that exist: `web/src/features/switcher/QuickSwitcher.tsx`, `web/src/lib/store/db.ts`. New: `web/src/features/search/SearchPanel.tsx`, `web/src/features/search/SearchResult.tsx`.

Also: `web/src/features/switcher/switcherModel.ts`, `web/src/features/rooms/shortcuts.ts` (Ctrl/Cmd+Shift+F), `web/src/ui/Sheet.tsx` (existing dialog, `w-full max-w-md`, not a second sheet), `web/src/app/accountData.tsx` (sign-out already deletes the account database). Use `kv` for recent searches unless a migration keeps the outbox. Do not reuse `queryKeys.search`.

### Task 8

Plan paths that exist: `file/FileDisk.scala`, `file/Files.scala`, `file/FileTables.scala`, `file/FileRoutes.scala`. New: `file/BlobStore.scala`.

Also: `App.scala` (constructs the one `FileDisk` and passes it to `FileRoutes` and `AvatarRoutes`), `profile/AvatarRoutes.scala`, `profile/Avatars.scala`. Avatars stay on `FileDisk`. A `BlobStore` that owns the whole directory will sweep avatar `*.part` files and, later, move avatar bytes. `Schema.tableDefinition` is how the invites rebuild detects an old `CHECK`. New `message_files` columns need defaults so current `INSERT` and `SELECT` lists keep working. Existing file tests must stay on the disk path and still see a 200 with bytes.

### Task 9

Plan paths that exist: `AppConfig.scala`, `build.mill`, `docker-compose.yml`, `.env.example`. New: `file/S3BlobStore.scala`.

Also: `server/resources/logback.xml` (only `okhttp3` is pinned to WARN; the AWS SDK must not log the secret or a presigned URL), `App.scala`, `AppConfig.local` (tests). Do not put MinIO on `network_mode: host`. LiveKit stays as it is. `fromEnvironment` must refuse `s3` with a missing variable by name. Checksum mode `WHEN_REQUIRED` and path-style access are still unproven against OCI.

### Task 10

Plan paths: `file/Uploads.scala`, `file/UploadRoutes.scala`, `file/UploadTables.scala` (all new), `http/RateLimits.scala`, `App.scala`. Those three file types do not exist yet.

Also: `file/Files.scala`, `file/FileSniff.scala`, `file/FileName.scala`, `file/FileRoutes.scala` (the live `onStored` callback), `socket/SharedFile.scala`, `server/resources/application.conf`, `http/RequestGuards.scala` (PUT and DELETE already require an allowed `Origin`). Part routes need their own size limit and timeout. The 1 GiB bucket must be raised or disabled for the 10 GiB acceptance. Quota has to count open sessions.

### Task 11

Plan paths that exist: `file/FileRoutes.scala`, `web/StaticSite.scala` (full path `server/src/com/worxbend/vesper/web/StaticSite.scala`), `web/vite.config.ts`.

Also: `file/ContentDisposition.scala`, `file/FileSniff.scala` (or inline audio and video stays attachment), `server/test/.../file/FileTests.scala`, `web/src/lib/files.ts` (`fileHref` is `/api/files/{id}` and is used as `img` src and download `href`). Disk mode must keep 200, `nosniff`, disposition, and body. A 302 must not be issued for a non-member. Presign lifetime is 5 minutes. Do not log the URL.

### Task 12

Plan paths that exist: `web/src/lib/sync/outbox.ts`, `web/src/lib/files.ts`, `web/src/features/room/Composer.tsx`. New: `web/src/lib/upload/uploadManager.ts`, `web/src/lib/upload/parts.ts`.

Also: `web/src/lib/store/db.ts`, `web/src/lib/sync/outbox.test.ts`, `web/src/lib/api/client.ts` (`uploadFile`), `web/src/app/accountData.tsx`, `web/src/features/room/useRoomMessages.ts` (pending sends). Do not put the `File` bytes on `OutboxEntry`. Keep part state outside the whole-file `uploaded` counter. Remove `FILE_LIMIT_BYTES` in `attachRefusal`, not only in the outbox.

### Task 13

Plan paths that exist: `web/src/features/room/MessageItem.tsx`, `file/FileSniff.scala`. New: `web/src/features/room/Attachment.tsx`.

Also: `web/src/lib/files.ts` (`isPreviewable` is the four image types), `file/FileRoutes.scala` (`bodyType` and `dispositionKind`), `web/vite.config.ts` and `StaticSite.scala` if the media origin is still missing. Players that point at `/api/files/{id}` only work inline when the stored type and the disposition say inline.

### Task 14

New: `file/MoveToStorage.scala`. `App.scala` `main` currently calls `listen` and ignores `args`.

Select `message_files` where storage is disk. Do not scan `files/`. Verify size and sha256 before deleting the disk name. A second run finds nothing to move. An interrupted run leaves the row on disk until the copy is verified. Avatar ids are not rows in `message_files`.

### Task 15

New: `docs/deploy-oci.md`. Plan paths that exist: `README.md`, and `file/S3BlobStore.scala` once Task 9 exists. Startup check belongs with the S3 client, not a second HTTP stack.

### Task 16

Plan paths that exist: `docs/adr/0003-attachment-bounds.md`, `docs/review-2026-12.md`. New: `docs/adr/0009-object-storage-for-files.md`, `docs/adr/0010-full-text-search.md`.

Append a round 3 section to the review. Do not replace the file. ADR 0003 is "Accepted" and states the 25 MB cap in one paragraph. Supersede that sentence from 0009. Do not renumber.

## Checked and left out

Checked the schema, file route, sniff, rate limits, account search, cache, outbox, room log, read markers, CSP, Pekko limits, compose file, e2e seed, and FTS5 on sqlite-jdbc 3.54.1.0 and on Node's SQLite. Did not start MinIO or OCI, and did not run the test suite. Risk: a later edit can still miss a raw `INSERT INTO messages` if one is added after this note. The four call sites above are the ones in the tree today.
