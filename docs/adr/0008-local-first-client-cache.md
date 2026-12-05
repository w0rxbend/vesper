# The web client keeps a local-first cache

Accepted on 2026-12-05, with round 2 (`tasks/round2-spec.md`). This record covers the browser client only. The server contract it relies on (delta sync, tombstones, read markers, member-wide `message` frames) is in the round 2 spec and `docs/pekko.md`.

## Context

In round 1 the web client kept everything in memory. Every page load fetched the account, the room list and the newest page of each open room before it could paint. Each tab opened its own WebSocket, so five tabs used five of the eight sockets an account may hold, and each tab received every frame. A message written while offline was lost. A room log of several thousand messages was paged in again on every visit.

Round 2 asked for a fast client that uses the browser's storage: a warm start that paints the room list in under 300 ms, offline reading, messages that survive a reload or a lost network, and one socket per browser.

## Decision

1. **One IndexedDB database per account.** The database is named `vesper-{accountId}` and is opened through the small `idb` wrapper. It has four stores:
   - `kv`: cached query answers (rooms, room details, contacts, contact requests, bookmarks, invites), the settings copy, and the account record for an offline start;
   - `messages`: messages per room, in time order;
   - `rooms`: the sync mark of each room;
   - `outbox`: messages and files waiting to be sent.

   Everything read back from the database is validated again with zod, because a stored shape can be older than the running code.
2. **Paint from the cache, then revalidate.** At startup the cached lists are put back into TanStack Query and marked stale, so the first screen that uses them fetches fresh data. When the last account id is known, the signed-in shell opens from the cached account while `GET /api/account` runs in the background. A `401` from that check signs the user out and wipes the data.
3. **Delta sync for room logs.** A room log paints from IndexedDB, then asks for `GET /api/rooms/{id}/messages?after={id}`, follows `hasMore`, and removes the messages listed in `deletedIds`. Older history reads the cache first, then `?before=`. The sync mark moves only on HTTP answers, never on socket frames, so a frame that arrives after a gap cannot hide the gap. The client starts the room over when the server rejects the mark with `400`, after ten delta rounds in a row, or when the last sync is more than 25 days old, because the server keeps tombstones for 30 days.
4. **Bounded storage.** Each room keeps its newest 5,000 messages. Above 60,000 messages in total, the rooms opened longest ago are dropped. A room open in any tab is never dropped. `navigator.storage.persist()` is called only when the browser already grants it, or from a button in Settings.
5. **An outbox for sending.** A message is written to the outbox before it is sent and shows as queued, sending, uploading or failed. It is retried with the same `clientMessageId`, which the server already treats as idempotent, so a lost answer never creates a duplicate. Network errors, `5xx`, `429` and `401` are retried with backoff, and at once when the browser comes back online or the socket reconnects. Other `4xx` answers mark the message failed until the user chooses Retry or Discard. An upload that resumes skips the files the server already lists. A Web Lock makes sure only one tab sends at a time.
6. **One socket per browser, owned by an elected leader tab.** Tabs elect a leader with `navigator.locks`. Only the leader opens `/ws`. It writes each frame to IndexedDB first, then fans it out to the other tabs over the account's `BroadcastChannel`. It joins the rooms that any tab is viewing and forwards commands from the other tabs. Follower tabs repeat their state every 10 seconds, and the leader forgets a tab it has not heard from for 35 seconds. When the leader tab closes, another tab takes the lock, opens the socket, rejoins every tab's rooms and runs a catch-up sync. Messages on the channel are validated with zod, because tabs can run different builds right after a deploy. A call stays in the tab that joined it.
7. **A service worker for the app shell only.** `vite-plugin-pwa` (Workbox) precaches the built files, including the lazily loaded LiveKit chunk, and answers navigations with `index.html`. Its scope is `/`. It never answers `/api` or `/ws`, which also covers file downloads and avatars, and it caches nothing at runtime. A new version waits until the user accepts the update prompt.
8. **The data-at-rest rule.** Account data is kept on the device only while that account is signed in on it:
   - sign-out, any `401`, and a socket closed for an ended session (4401) delete the account's database, and the other tabs are told to sign out too;
   - when the sign-in page shows without a session, the last account's database and the `vesper.lastAccount` key in localStorage are deleted;
   - when an account's data opens, any other `vesper-{uuid}` database left in the browser is deleted;
   - passwords and session tokens are never stored by the client. The session stays an HttpOnly cookie that scripts cannot read. localStorage holds only the last account id.

## Alternatives considered

1. **Memory only, as in round 1.** This is the simplest option, but every start waits for the network, nothing works offline, and a message written offline is lost. Rejected.
2. **Dexie instead of `idb`.** Dexie's main extra is live queries, which TanStack Query already provides here. It would add about 30 kB to a main chunk with a 150 kB gzip budget, against about 1 kB for `idb`. Rejected.
3. **One socket per tab.** This is what round 1 did. It spends the eight-socket cap on tabs, duplicates every frame, and gives each tab its own view of the outbox. Rejected.
4. **A SharedWorker that owns the socket.** It would avoid leader election, but support for SharedWorker on mobile browsers has been uneven, and a worker cannot share the page's TanStack Query cache. Leader election needs only Web Locks and BroadcastChannel, which every target browser has. Rejected.
5. **Caching `/api` responses in the service worker.** Cache Storage is shared by every account in the browser profile and is not covered by the per-account wipe, and it would serve stale answers that IndexedDB already holds with better structure. Rejected.

## Consequences

1. A warm start paints the room list from IndexedDB in about 107 ms on the development machine (median of five runs), and in about 57 ms even when every `/api` call is delayed by 3 s, because it no longer waits for the network. The room list, the open room logs and the outbox work offline.
2. Messages, room lists and contact lists rest unencrypted on the device, protected only by the browser profile and the operating system account. Someone who opens the browser profile while the account is still signed in can read them. The wipe rules above limit the exposure to accounts that are signed in.
3. Desktop notifications for messages carry up to 140 characters of the message text, so text can appear on a lock screen. There is no setting to hide it yet; adding one needs a new key in the server's settings whitelist.
4. The client is more complex: leader election, frame fan-out, sync marks and the outbox each have their own tests (`roomSync.test.ts`, `outbox.test.ts`, `socketHub.test.ts`), and `web/e2e/offline.spec.ts` and `rooms.spec.ts` check them in a real browser.
5. Chrome can freeze a background leader tab. Follower tabs then show "reconnecting" until the leader thaws or closes. This is not handled yet.
6. The service worker install downloads about 1.66 MB, including about 600 kB for LiveKit, so a call can open without downloading LiveKit first.
7. Removing leftover databases uses `indexedDB.databases()`, which Firefox supports only from version 126. On older browsers the cleanup is skipped and logged.
8. Where IndexedDB is missing, the app loads `fake-indexeddb` on demand. There is then one code path, but nothing survives a reload.
