# Client data and platform layer

What the screens build on. The contract with the server is `tasks/round2-spec.md`; every round 2
field is optional in the zod guards (`lib/api/schemas.ts`), so the client also runs against a server
that has not shipped it yet.

## How data flows

1. **IndexedDB per account** (`lib/store/db.ts`, database `vesper-{accountId}`, via `idb`): stores
   `messages` (per room, ordered by time), `rooms` (sync marks), `kv` (cached query answers, the
   settings copy, the account for offline start), and `outbox`. It is deleted on sign-out and on any
   401 (`wipeAccountData`).
2. **Paint from cache, then revalidate.** Lists (`rooms`, `room`, `contacts`, `contact-requests`,
   `bookmarks`, `invites`) are copied into IndexedDB and put back into the TanStack Query cache at
   startup as stale data (`lib/store/queryPersist.ts`). Screens keep using plain `useQuery`.
3. **Room logs** (`lib/sync/roomSync.ts`, `lib/store/messageCache.ts`) read from IndexedDB first,
   then delta-sync with `?after=` and `deletedIds`; older pages read the cache, then `?before=`.
   Each room keeps the newest 5,000 messages; beyond 60,000 in total the least recently opened rooms
   are dropped.
4. **Outbox** (`lib/sync/outbox.ts`): a sent message is stored first, shown as pending, and retried
   with the same `clientMessageId` after reloads, offline periods, and reconnects.
5. **One socket per browser** (`lib/sync/socketHub.ts`): tabs elect a leader with
   `navigator.locks`; the leader owns the socket, stores frames in IndexedDB, and fans them out on the
   account's `BroadcastChannel`. A follower takes over when the leader tab closes.
6. **Settings** (`lib/settings/`): applied at once, saved after 600 ms, version-checked; on 409 the
   server copy is taken and local changes are re-applied on top.

## Hooks for screens

| Hook | Module | Gives |
| --- | --- | --- |
| `useRoomMessages(roomId)` | `features/room/useRoomMessages.ts` | The log, oldest first, plus the infinite query (`fetchNextPage` for older history; an empty page means the start). |
| `useSendQueue(roomId)` | same | `pending` (status `queued`, `sending`, `uploading`, `failed`, with `error`), `send(body, files)`, `retry(id)`, `discard(id)`, `uploadErrors`. |
| `useReadMarker(roomId, newestVisibleId)` | `app/reading.ts` | Posts the read marker (debounced, tab visible only). Pass `null` while the newest message is off screen. |
| `useUnreadTotal()` | `app/reading.ts` | Sum of `unreadCount` over rooms (server counts plus live frames). |
| `useDocumentVisible()` | `app/reading.ts` | Whether this tab is visible. |
| `useSettings()` / `useUpdateSettings()` | `app/settings.ts` | The live settings document; `update({ appearance: { theme: "daylight" } })`. |
| `useNotificationPermission()` | `app/device.ts` | `permission` and `request()`. Call `request` only from a click. |
| `useLocalData()` | `app/device.ts` | `usage()` (storage estimate), `persist()` (from a button), `clearCache()`. |
| `usePwaUpdate()` | `app/device.ts` | `updateReady`, `offlineReady`, `update()`, `dismiss()` for a "new version" notice. |
| `useSocketStatus()`, `useSocketFrames(fn)`, `useRoomView(roomId)` | `app/socket.tsx` | Unchanged from round 1; they work the same in leader and follower tabs. |

Other APIs: `api.declineInvite`, `api.markRead`, `api.updateProfile`, `api.uploadAvatar`,
`api.deleteAvatar`, `api.settings`, `api.saveSettings` (`lib/api/client.ts`). `usePageTitle(title)`
sets the page title; the unread count is prefixed by the shell.

## Themes

`lib/settings/theme.ts` writes `data-theme`, `data-density`, `data-message-layout`,
`data-reduce-motion`, `data-show-avatars`, and `--font-scale` on `<html>`. `styles.css` holds the
token sets for `night-glass` (default), `midnight` (solid, no blur), and `daylight`, plus the custom
variants `compact:`, `log-compact:`, `no-avatars:`, and `daylight:`. Use tokens (`text-fg`,
`bg-panel`, `text-on-accent`, `py-row`, `gap-gutter`, `p-panel`), never raw colors such as
`text-white`, or the screen will not follow the daylight theme. `themeContrast.test.ts` checks AA
contrast for every text token on every surface.

## Notifications

`lib/notify/notify.ts` gates desktop notifications: permission granted, `notifications.desktop` on,
no tab of the account visible, and `rings` or `messages` (`all`, `mentions-direct`, `none`). Only the
socket leader tab shows them. `lib/notify/attention.ts` sets the title count and the app badge.
