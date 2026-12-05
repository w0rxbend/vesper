# The Vesper server on Pekko

Status: describes the server as built after the rebuild (`tasks/rebuild-spec.md`) and round 2 (`tasks/round2-spec.md`). Updated on 2026-12-05. The decisions behind it are ADR 0005 (Pekko and SQLite), ADR 0006 (LiveKit carries the call) and ADR 0007 (LiveKit webhooks own call presence). Where this file disagrees with `GLOSSARY.md`, the glossary wins. Where it disagrees with the code, the code wins and this file should be fixed.

## What runs where

| Piece | Owns | Does not own |
| --- | --- | --- |
| Pekko HTTP | Cookie sessions, the REST API, file and avatar bytes, the WebSocket upgrade, LiveKit join tokens, the LiveKit webhook, the built web app when `VESPER_WEB_DIR` is set | Media bytes, LiveKit's signaling |
| `RoomHub` actor | Open sockets per account, room viewers, which accounts rosters may list, the latest call snapshot per live room, the disconnect grace for presence | Any durable row |
| `ConnectionActor` (one per socket) | Parsing client commands for one socket, the only write path to that socket | Any durable row |
| `CallPresence` actor | Who is in each live call, the ring timeout, the reconcile with LiveKit, when a call ends | The message log, membership rights |
| SQLite (WAL) | Every durable row (see "Durable rows") | Live sockets |
| `files/` beside the database | File and avatar bytes under generated ids | Who may read them |
| LiveKit server | Media and LiveKit's own signaling for each call | Accounts, the log, the ring, who may join |

## Process and thread pools

One OS process runs the Pekko `ActorSystem`, Pekko HTTP and the SQLite connections. It binds one port (`VESPER_BIND`, `VESPER_PORT`). It is the only writer of the SQLite file. Pekko Cluster, Artery remoting and Pekko Persistence are off.

| Pool | Size | Runs |
| --- | --- | --- |
| Pekko default dispatcher | Pekko default | Actors, HTTP routing, socket streams. Never JDBC and never a blocking network call. |
| `vesper.database-dispatcher` | 12 threads, throughput 1 | Every JDBC call: route handlers, socket commands, presence refreshes, housekeeping. |
| `vesper.livekit-dispatcher` | 2 threads, throughput 1 | LiveKit RoomService calls, each with a 2 s connect, 3 s read and 5 s total timeout. |

`Store.scala` holds one writer connection, which serializes all writes, and six read-only connections (`vesper.store.reader-connections`). A read runs inside one transaction, so all its statements see one snapshot. At startup the server runs `PRAGMA optimize=0x10002` so the planner has fresh statistics for every table; at shutdown it runs a plain `PRAGMA optimize`.

A housekeeping job runs every minute. It clears idle rate-limit keys and expired sessions, drops message tombstones older than 30 days, and runs a truncating WAL checkpoint. The WAL size limit is 64 MiB.

## Actors

All actors use the typed API. None of them runs JDBC or a network call inside its message handler. Such work runs as a future on the right pool, and the answer comes back as a message (`pipeToSelf`).

### RoomHub

There is one hub, named `room-hub`. Its front door, `RoomHub.scala`, turns every call into a fire-and-forget message, so routes and database futures can call it from any thread. It keeps only in-memory state:

1. `sockets`: every open socket per account. An account may hold at most eight sockets; the ninth is closed.
2. `viewers`: the sockets that joined each room view.
3. `calls`: the latest call snapshot per live room, replayed to a new viewer.
4. `leaving`: accounts whose last socket closed less than the disconnect grace (2 s) ago.
5. `shown`: accounts that others may see as present. A roster lists only these accounts, so an account that is invisible, or that turned off `privacy.showStatus`, never appears in "here now". An account is left out until its first presence report arrives.

The hub renders each frame once and sends the same string to every recipient.

### ConnectionActor

One actor runs per upgraded WebSocket. It is spawned when the socket stream starts. It knows the account id, the session token the socket opened with, the rooms the socket views, and the joins whose membership check is still running. A leave that arrives before the join answer cancels the join.

Frames go out through a bounded queue of 64 frames. A client that leaves the queue full is too slow; its socket is closed once and the actor stops. The actor re-checks the session every 60 seconds and closes the socket when the session is gone.

### CallPresence

There is one, named `call-presence`. It loads live calls from the database at startup, then tracks the participants of each call by LiveKit participant sid. Remembering sids lets it ignore a late `participant_left` from an earlier connection and a late `participant_joined` for a connection that already left. `CallRoster` publishes an immutable snapshot of each call for HTTP routes, so `GET /api/rooms/{id}` never waits on the actor. See "Call lifecycle".

### Shared state outside actors

1. `Presence` (`presence/Presence.scala`) keeps the set of connected accounts and what contacts were last told, in concurrent maps. The hub reports connects and disconnects to it, and profile and settings writes ask it to recompute.
2. Rate-limit buckets (`http/RateLimits.scala`, `account/SignInLimiter.scala`) live in memory and reset on restart. The registration limit is stored in SQLite (`registration_attempts`).

## Durable rows

SQLite is the record. A command that changes the record commits, then tells the hub. A failed commit tells nobody. Message text is markdown, and the client renders it without raw HTML.

| Table | Holds |
| --- | --- |
| `accounts` | Email, Argon2id hash, handle, display name, avatar file id and type, status (`online`, `idle`, `dnd`, `invisible`), status text, accent |
| `account_settings` | One versioned settings document (JSON, at most 8 KiB) per account |
| `sessions` | Hashed cookie token, account, expiry |
| `registration_attempts` | Registrations per client address, for the hourly limit |
| `contact_requests`, `contact_request_sends`, `contacts` | Contact requests, their send budget, and accepted pairs |
| `bookmarks` | Private pins on rooms (pinned rooms) and accounts (favorites) |
| `rooms` | Name, creator, direct-pair flag, call mode (`idle`, `voice`, `video`) and call id |
| `memberships`, `invites` | Members, and invites that are pending, accepted, revoked or declined |
| `messages` | Room, author, body, client message id, kind (`text`, `call_started`, `call_ended`), created time |
| `message_sequence` | One row: the last rowid handed to a message, so a deleted rowid is never reused |
| `message_deletions` | Tombstones (message id, room, rowid, created and deleted time) for delta sync, kept 30 days |
| `message_files`, `deletion_requests` | File rows per message, and open deletion requests |
| `room_reads` | One read marker per account and room (message id and rowid) |

Messages, delta cursors, tombstones and read markers are ordered by rowid. Each insert takes its rowid from `message_sequence` in the same transaction. A member who accepts an invite gets a read marker at the room's newest message, so old history does not count as unread.

The client message id is unique per author. A retry with the same id and body returns the stored row. The same id with a different body is refused. The unique constraint is the claim, not a read before the insert.

## HTTP

Every route except register, sign-in, health and the webhook needs the session cookie. Unsafe methods must come from an allowed `Origin` (`VESPER_ORIGINS`). JSON bodies must be `application/json` and at most 64 KiB. Errors have the shape `{"error","message"}`. A non-member and a missing room get the same answer. The routes are:

1. Accounts and sessions: `POST /api/accounts`, `POST /api/session`, `DELETE /api/session`, `GET /api/accounts?q=` (search).
2. Profile and settings: `GET` and `PATCH /api/account`, `PUT` and `DELETE /api/account/avatar`, `GET /api/avatars/{accountId}`, `GET` and `PUT /api/account/settings`.
3. Contacts and bookmarks: `/api/contact-requests` (list, send, accept, decline), `/api/contacts` (list, remove), `/api/bookmarks` (list, add, remove).
4. Rooms: `GET` and `POST /api/rooms`, `POST /api/rooms/direct`, `GET` and `PATCH /api/rooms/{id}`, `POST /api/rooms/{id}/invites`, `POST /api/rooms/{id}/read`.
5. Invites: `GET /api/invites`, `POST /api/invites/{id}/accept`, `/revoke` and `/decline`.
6. Messages: `POST /api/rooms/{id}/messages`, `GET /api/rooms/{id}/messages?before=` (history, newest first) or `?after=` (delta, oldest first, with `hasMore` and `deletedIds`), `DELETE /api/messages/{id}`, deletion requests.
7. Files: `POST /api/rooms/{id}/messages/{messageId}/files`, `GET /api/files/{id}`. Bytes follow ADR 0003.
8. Calls: `POST /api/rooms/{id}/call`, `POST /api/rooms/{id}/call/token`, `POST /api/livekit/webhook`.

The exact fields are in `tasks/rebuild-spec.md` and `tasks/round2-spec.md`.

## WebSocket

`GET /ws` needs an allowed `Origin` and a live session cookie. The socket carries live notices only. It is not a second log: delivery is at most once, and a client that misses a frame reads the log again (the web client uses `?after=` deltas).

Limits, enforced in the stream before a frame reaches the actor:

1. A frame over 16 KiB closes the socket (close code 1009).
2. More than 30 commands in 10 seconds closes the socket (1008).
3. A ninth socket for one account is closed (1008).
4. A dead session closes the socket at the next 60-second check (4401).
5. Binary frames are answered with an `invalid` error.

Pekko HTTP always closes with code 1000, so before closing the server sends a final `error` frame with a `closeCode` field that holds the intended code. The server also sends WebSocket pings after 20 seconds of silence and drops a peer that sends nothing for 70 seconds. Compression is off.

### Client to server

| Command | Fields | Effect |
| --- | --- | --- |
| `join` | `roomId` | Checks membership, then makes the socket a viewer of the room. A non-member is sent an error and the socket closes. |
| `leave` | `roomId` | Stops viewing the room. |
| `startCall` | `roomId`, `mode` (`voice` or `video`) | Starts a call, or joins the running one. Answers with `token`. |
| `acceptRing` | `roomId` | Answers with `token` for the running call. |
| `declineRing` | `roomId` | Changes nothing on the server. |
| `ping` | none | Answers with `pong`. |

### Server to client

| Frame | Fields | Sent to |
| --- | --- | --- |
| `message` | `id`, `roomId`, `authorId`, `body`, `clientMessageId`, `kind`, `createdAt` | Every socket of every room member |
| `file` | `roomId`, `messageId`, `id`, `originalName`, `mediaType`, `byteSize` | Every socket of every room member |
| `messageDeleted` | `roomId`, `messageId` | Viewers of the room |
| `roster` | `roomId`, `accounts`, `callMode` | Viewers of the room, on every view change. Lists only shown accounts. |
| `ring` | `roomId`, `callId`, `mode`, `authorId` | Every socket of every member except the starter |
| `call` | `roomId`, `callId`, `mode`, `participants` | Every socket of every member, and viewers. Also replayed to a new viewer. |
| `callEnded` | `roomId`, `callId` | Every socket of every member, and viewers |
| `token` | `roomId`, `url`, `token`, `mode` | The socket that sent `startCall` or `acceptRing` |
| `read` | `roomId`, `messageId` | Every socket of the reader, only when the marker moved |
| `invite` | `inviteId`, `roomId`, `roomName`, `inviterId` | Every socket of the invitee |
| `inviteDeclined` | `inviteId`, `roomId` | Every socket of the inviter |
| `settings` | `version` | Every socket of the account, including the tab that saved |
| `presence` | `accountId`, `status` (`online`, `idle`, `dnd`, `offline`) | Every socket of the account's contacts, only when the shown value changed |
| `pong` | none | The socket that sent `ping` |
| `error` | `error`, `message`, and `closeCode` on a closing frame | The socket concerned |

`message` and `file` go to every member, not only to viewers, so unread counts, the room-list preview and notifications follow rooms that are not on screen. Accounts outside the room get nothing.

## Account presence

An account is connected while it holds at least one socket. When its last socket closes, the hub waits 2 seconds before reporting it offline, so a page reload does not flicker. `Presence` then computes what others see: `offline` when the account is not connected, its status is `invisible`, or `privacy.showStatus` is false; otherwise `online`, `idle` or `dnd` as set. A `presence` frame goes to contacts only when that shown value changes. A change of status text sends no frame. The same rule decides whether rosters may list the account.

## Call lifecycle

The server decides whether a call exists. LiveKit decides who is in it (ADR 0007).

1. **Start.** `startCall` or `POST /api/rooms/{id}/call` checks membership, claims the room with one `idle` to `voice` or `video` update, and commits one `call_started` message. That message id is the call id. The hub rings the other members, and the starter gets a token at once. A start while a call is up returns a token for the running call and writes no second row.
2. **Join.** `acceptRing` or `POST /api/rooms/{id}/call/token` checks membership and returns a token. A decline mints nothing. The browser then connects to LiveKit directly.
3. **Presence.** `POST /api/livekit/webhook` verifies LiveKit's signature with the API key and secret and answers `401` otherwise. `participant_joined`, `participant_left` and `room_finished` move participants in and out. Identities that are not account ids, unknown rooms and non-members are ignored and logged. Each change goes out as a `call` frame.
4. **End.** A call ends when the last participant leaves, or when LiveKit finishes a room that someone had joined. The end is `UPDATE rooms SET call_mode='idle', call_id=NULL WHERE id=? AND call_id=?`, followed by one `call_ended` message, so duplicate or late webhooks cannot write a second end. The hub sends `callEnded` and ignores an end that names an older call than the one it knows.
5. **Ring timeout.** A call that nobody joins in LiveKit within 60 seconds is ended. First the server asks LiveKit whether someone is in the room after all, in case a join webhook was lost.
6. **Reconcile.** At startup and every 30 seconds, the server asks RoomService about every call it believes is live and ends those that LiveKit no longer has. An unreachable LiveKit ends nothing.

Leaving a room view, or losing the socket, never ends a call.

## Failure

1. A database error fails the request or socket command with `internal`. The process never reports a message as stored when it was not.
2. A slow or unreachable LiveKit delays nothing else, because RoomService calls have their own pool and timeouts. Reconcile then ends no call.
3. Without `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`, call requests answer `503 unavailable` and webhooks are refused. Accounts, rooms and the log keep working.
4. On restart, sockets reconnect, presence starts empty, and `CallPresence` rebuilds live calls from the database and LiveKit.
5. A second server process must not open the same SQLite file.

## Project structure

```
build.mill            Mill build. Scala 3, Java 17 or newer, -Werror.
server/src            The server. Package com.worxbend.vesper.
server/test           MUnit tests, including a fake LiveKit (call/FakeLiveKit.scala).
server/resources      application.conf: thread pools, HTTP and socket limits.
web/                  The browser client (React, LiveKit client SDK).
```

Server modules: `account`, `contact`, `room`, `message`, `file`, `profile`, `presence`, `socket`, `call`, `http`, `web`. A module reaches another module's tables only through that module's functions.

## Commands

```
./mill server.compile
./mill --ticker false server.test
./mill server.run
./mill show server.assembly
```

`server.run` reads its settings from environment variables (see `.env.example`). It does not start LiveKit; `docker compose up -d livekit` does.

## Boundaries

Always:

1. Use the glossary names: account, handle, room, member, contact, invite, call, message, deletion request.
2. Commit the row before the push.
3. Check the session, then membership, before a token is minted or a room is read.
4. Keep file and avatar fetches behind their visibility checks.
5. Run JDBC on the database dispatcher and RoomService calls on the LiveKit dispatcher.

Ask first:

1. Enabling Pekko Cluster, Persistence or Artery.
2. Replacing SQLite with PostgreSQL, or moving file bytes to object storage.
3. A second LiveKit node, Redis, TURN, egress or SIP.
4. Changing ADR 0002, ADR 0003 or ADR 0004.

Never:

1. Put the LiveKit API secret in the browser.
2. Speak LiveKit's media protocol from the server, or hand-roll the token instead of using `io.livekit:livekit-server`.
3. Store the message log in an actor mailbox or a Pekko journal.
4. Let a link or a room id admit a non-member.
5. Turn on a camera or microphone from the ring.
6. End a call because a socket closed or because LiveKit could not be reached.

## Sources

Pekko 2.0.0 requires Java 17 or newer and is published for Scala 2.13 and Scala 3: [Pekko 2.0.0 release notes](https://pekko.apache.org/docs/pekko/current/release-notes/releases-2.0.html). LiveKit's server is Go: [livekit-server](https://pkg.go.dev/github.com/livekit/livekit-server). Tokens are minted on a backend: [Authentication](https://docs.livekit.io/frontends/build/authentication.md). The server SDK that signs tokens is `io.livekit:livekit-server`: [server-sdk-kotlin](https://github.com/livekit/server-sdk-kotlin/blob/main/README.md). Ports and the note that 7880 sits behind TLS are in [Ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/). Host networking for Docker is in [Deploying LiveKit](https://docs.livekit.io/transport/self-hosting/deployment/). Self-hosted token removal does not invalidate an already issued token: [Tokens and grants](https://docs.livekit.io/realtime/server/generating-tokens/).
