# Vesper round 2 spec (2026-12-05)

Contract between backend and frontend for round 2. `tasks/rebuild-spec.md` still holds for
everything not changed here. Terms: `GLOSSARY.md`.

Goals, in the user's words: a better room list, favorite accounts, a rich frontend client that
uses browser technology (local database, cache) to be fast, profile settings like Discord
(appearance and more) saved on the backend, server read markers, and fixes for the open gaps
(screen share / device switch / reconnect untested, slow log past 1,000 messages, no invite
decline, stale ADR 0005, ADR 0006 and `docs/pekko.md`).

## Backend additions

All new JSON routes follow the existing rules: session cookie, Origin check on unsafe methods,
`application/json`, 64 KiB body limit, `{"error","message"}` errors, JDBC on the database
dispatcher, additive migrations in `Schema.scala`.

### Read markers

- Table `room_reads(account_id, room_id, last_read_message_id, last_read_at, PRIMARY KEY(account_id, room_id))`.
- `POST /api/rooms/{id}/read` `{"messageId"}` → `204`. Member only (403 otherwise). The marker
  only moves forward (a message older than the stored one is ignored, still 204). Unknown
  message or a message from another room → 400 `invalid`.
- `GET /api/rooms` items gain `"unreadCount": int` (messages after the marker not written by the
  caller, capped at 999) and `"lastReadMessageId": string|null`. Computed in the same single SQL
  query (no N+1).
- Socket frame to all of the caller's sockets (every tab and device):
  `{"type":"read","roomId","messageId"}`.

### Delta sync for the client cache

- `GET /api/rooms/{id}/messages?after={messageId}` → up to 200 messages strictly newer than
  `after`, oldest first, plus `"hasMore": bool`. `before` keeps working as today (newest first).
- `GET /api/rooms/{id}/messages` responses gain `"deletedIds": [messageId…]` when `after` is used:
  ids of messages deleted since `after` was written (keep a `message_deletions(room_id,
  message_id, deleted_at)` tombstone table; tombstones older than 30 days may be purged).
- Socket frame on delete: `{"type":"messageDeleted","roomId","messageId"}` to viewers of the room.
- `message` and `file` frames go to every socket of every room member, not only to viewers of the
  room, so unread counts, the room list preview and message notifications follow rooms that are not
  on screen. Accounts outside the room get nothing. (Found by the read-marker end-to-end test: with
  viewers only, a badge waited up to 30 s for the room list refetch.)

### Invites

- `POST /api/invites/{id}/decline` → `204`, invitee only. A declined invite is gone for the
  invitee and the inviter sees it as declined; re-inviting later creates a new invite.
- `GET /api/invites` items gain `"roomName"`, `"inviter":{"id","handle","displayName"}`.
- Socket frames to the invitee: `{"type":"invite","inviteId","roomId","roomName","inviterId"}`
  when invited; to the inviter's sockets `{"type":"inviteDeclined","inviteId","roomId"}`.

### Profile, settings, presence

- Accounts gain `avatar_file_id` (nullable), `status` (`online|idle|dnd|invisible`, default
  `online`), `status_text` (0–80 chars), `accent` (one of a fixed palette of 8 hex colors).
- `PATCH /api/account` accepts any of `displayName`, `statusText`, `status`, `accent`.
- `PUT /api/account/avatar` (multipart or raw body, ≤ 2 MB, sniffed png/jpeg/webp only, re-checked
  like ADR 0003) and `DELETE /api/account/avatar`. `GET /api/avatars/{accountId}` serves it to
  any signed-in account that shares a room or is a contact, with `Cache-Control: private,
  max-age=86400` and an `ETag`; others 404. Account cards (search, contacts, room members,
  peers) gain `"avatarUrl": string|null` (versioned, e.g. `/api/avatars/{id}?v={fileId}`).
- `GET /api/account/settings` → `{"version": int, "settings": {...}}`;
  `PUT /api/account/settings` `{"version", "settings"}` → `200` with the new version, `409`
  `conflict` (body has the current version and settings) when `version` is stale. The server
  validates the settings document against a whitelist and stores it as JSON (≤ 8 KiB):
  ```json
  {
    "appearance": { "theme": "night-glass|midnight|daylight", "density": "cozy|compact",
                    "fontScale": 0.875-1.25, "reduceMotion": "system|on|off",
                    "messageLayout": "bubbles|compact", "showAvatars": true },
    "notifications": { "rings": true, "messages": "all|mentions-direct|none",
                       "sounds": true, "desktop": true, "badge": true },
    "calls": { "joinMuted": false, "joinCameraOff": true, "noiseSuppression": true,
               "echoCancellation": true, "autoGainControl": true },
    "privacy": { "showStatus": true },
    "rooms": { "sort": "activity|name", "pinned": [roomId…max 50] }
  }
  ```
  Unknown keys are dropped, bad values → 400 `invalid` naming the field. Device ids stay in the
  browser only (they are per machine).
- Socket frame to the caller's other sockets on change: `{"type":"settings","version"}` (the
  client refetches).
- Presence: an account is online while any socket is attached and its status is not
  `invisible`; `idle` and `dnd` are shown as set. Push `{"type":"presence","accountId","status"}`
  to the sockets of that account's contacts on change (debounced 2 s on disconnect to absorb
  reloads). `GET /api/contacts` items gain `"presence"`, `"statusText"`, `"avatarUrl"`.
  `privacy.showStatus=false` makes the account appear offline to others.

### Favorites

Favorites are the existing account bookmarks (`POST /api/bookmarks {accountId}`); pinned rooms are
room bookmarks. `GET /api/bookmarks` account items gain `presence`, `statusText`, `avatarUrl`,
`isContact`, and `directRoomId` (null until the direct room exists).

## Frontend: rich client

- **Local database:** IndexedDB (via `idb` or Dexie) per signed-in account
  (`vesper-{accountId}`): rooms, contacts, bookmarks, invites, settings, messages per room,
  outbox. The app paints from IndexedDB first, then revalidates. Messages sync with `after`
  deltas and `deletedIds`; older history pages in with `before`. Sign-out and a 401 delete the
  account's database. Cap stored messages per room (e.g. newest 5,000) and evict LRU rooms
  beyond a total budget; use `navigator.storage.persist()` when granted.
- **Optimistic send with an outbox:** a message appears at once with a pending state, survives
  reload and offline, and is retried with the same `clientMessageId` (the server is already
  idempotent on it).
- **Multi-tab:** one socket per browser via the Web Locks API leader election (`navigator.locks`)
  and BroadcastChannel fan-out of frames and cache writes; a follower takes over when the
  leader tab closes. Calls stay in the tab that joined them.
- **PWA:** `vite-plugin-pwa` (Workbox) precache of the built assets, navigation fallback to
  `index.html`, manifest with icons, update prompt. The service worker never caches `/api`,
  `/ws` or `/api/files` responses.
- **Notifications and badges:** Notification API for rings and messages while the tab is hidden
  (per settings, permission asked from a button, never on load), `navigator.setAppBadge` with
  the total unread, unread count in the document title, short ring sound via Web Audio (per
  settings).
- **Room list:** persistent sidebar list on desktop (collapsible), full screen on phone. Search
  (handle, display name, room name, fuzzy), filters All / Unread / Direct / Groups / Live,
  sort by activity or name, pinned section (drag to reorder, stored in settings), unread badges
  and bold names, live-call indicator with participant count, presence dot and avatar for direct
  rooms, last message preview with relative time. Keyboard: Ctrl/Cmd+K quick switcher, Alt+Up
  / Alt+Down to move between rooms, Alt+Shift+Up/Down to the next unread room.
- **Favorites:** a strip of favorite accounts (bookmarks) on Home and at the top of People with
  avatar, presence, status text, and one-click "open direct room" and "start voice call".
  Star toggle on account cards, contacts and search results.
- **Settings screen** (Discord-like, full-page with section nav): My profile (avatar upload with
  crop to square, display name, status, status text, accent), Appearance (theme, density, font
  scale, reduce motion, message layout, avatars), Notifications, Voice & video (input/output
  device pickers with mic test meter, processing toggles, join muted / camera off), Privacy &
  data (show status, clear local cache, storage usage via `navigator.storage.estimate()`),
  Sessions/sign out. Changes apply live and save to the backend (debounced, version-checked;
  on 409 merge by taking the server copy and re-applying the local change).
- **Themes:** `night-glass` (current), `midnight` (solid, no blur, higher contrast, cheaper to
  render), `daylight` (light theme). All through CSS custom properties; every theme passes
  WCAG AA contrast.
- **Room log:** virtualized (`@tanstack/react-virtual`) with dynamic row heights, stable scroll
  anchoring when older pages load, "jump to latest" and "new messages" divider at the read
  marker; read marker posted when the newest message is visible and the tab is visible
  (debounced).
- **Performance budget:** main chunk ≤ 150 kB gzip, LiveKit loaded only when a call opens,
  route chunks lazy, warm start from IndexedDB paints the room list in under 300 ms on this
  machine, scrolling a 5,000-message room stays at 60 fps (no long tasks over 50 ms).

## As built (2026-12-05)

Round 2 is built as specified above, with the deviations and additions below. The review of the round and the remaining gaps are in `docs/review-2026-12.md`, section 6.

Contract deviations:

1. `unreadCount` counts only text messages by others after the marker. Call lines (`call_started`, `call_ended`) do not count, which matches how the client counts live messages.
2. `message` and `file` frames go to every socket of every member (recorded under "Delta sync" above).
3. The avatar size cap is 2 MiB (2,097,152 bytes).
4. `avatarUrl` is `null` wherever the viewer may not see that avatar: search hits for strangers, bookmarked accounts that are neither contacts nor room co-members, and an inviter who is no longer visible. The flat `handle` and `displayName` fields on contact-request and invite items carry no avatar.
5. The `settings` frame goes to every socket of the account, including the tab that saved, because an HTTP request cannot tell which socket it came from. The client ignores a version it already has.
6. `GET /api/bookmarks` shows a non-contact account with presence `offline` and `statusText` `null`. Presence is shown to contacts only, because anyone can bookmark any account.
7. A repeated invite to the same pending invitee sends the `invite` frame again with the same `inviteId`.
8. Join muted and camera off apply to one-click calls from Favorites only. The pre-join check still starts with the microphone and camera off.

Contract details the spec left open:

1. `hasMore` and `deletedIds` appear only on `after` responses. Sending both `before` and `after` is `400`. An unknown cursor, including a deleted one whose tombstone was purged after 30 days, is `400 invalid`; the client then drops its cache for the room and reloads the newest page.
2. `PUT /api/account/settings` is a full replace: a field left out takes its default. `GET` with nothing stored returns version 0 and the default document.
3. The invitee no longer sees an invite they declined; the inviter sees it with status `declined`.
4. Accepting an invite places the new member's read marker at the room's newest message, so old history does not count as unread. When `room_reads` is first created on an existing database, every membership gets a marker at the room's newest message.

Schema additions beyond the spec: `accounts.avatar_media_type`, `room_reads.last_read_rowid`, `message_deletions.message_rowid` and `message_deletions.created_at` (so markers and cursors keep their place after a delete), and a one-row `message_sequence` table so SQLite never reuses the rowid of a deleted message.

Not done:

1. There is no setting to hide message text in desktop notifications.
2. When the server serves the built app, it does not set `Cache-Control: no-cache` on `sw.js` or `application/manifest+json` on the manifest.
3. `web/e2e/large-log.spec.ts` seeds its 5,000 messages straight into the SQLite file, because the posting rate limit would make the API take more than an hour. It fails on a long task over 200 ms; the recorded run had no long task at all (the browser reports only tasks over 50 ms).
