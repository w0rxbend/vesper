# Implementation Plan: Vesper

## Overview

Vesper is a standing room for registered accounts. Contacts come first. A room holds the log and, later, the call. The version is done when two members finish a conversation they would otherwise have put on Meet.

This file is the build for accounts, contacts, rooms, the log, and the call. Terms are in `GLOSSARY.md`. The brief is `docs/ideas/vesper.md`. ADR 0006 is the call: the upstream LiveKit Go server, and Pekko signing its join token. Tasks 9 through 13 in `tasks/todo.md` are that call, and they are implemented. Tasks 14 through 21 in `tasks/todo.md` are the follow-on: the call stays up across pages, the ring reaches an open page, one camera tile per person, roster marks, a file frame, format buttons, and Join call.

Build contacts, rooms, and the log before the call. The call is the last slice and the success test.

## Architecture

- The product server is Pekko. It signs LiveKit join tokens with `io.livekit:livekit-server` 0.10.0 and does not see the video. The API secret stays in that process. ADR 0006 and `docs/pekko.md`. Tasks 1 through 8 are that server without the token. Tasks 9 through 13 add the token and the join.
- LiveKit's official Go server carries the call. The old mediasoup crate pin, `mediasoup-client`, and the worker-child fallback are not the call.
- The browser package starts in task 2. Vite dev server on port 5173 proxies `/api` and `/ws` to the Pekko process on port 8080, so the session cookie is same-origin. The typecheck command is `npm run check`.
- Accounts, contacts, rooms, invites, messages, and files are ours. LiveKit does not hold that log. Pekko mints a token only for a member.
- An empty room has no LiveKit room. The LiveKit room exists only while the call has a joined member. The last leave ends the call. The Vesper room and the log remain.
- One `livekit/livekit-server` process on a host with a public IP. Docker host networking. UDP 50000–60000 for video, TCP 7881 when UDP fails, TCP 7880 behind TLS on 443 for `wss://`. The video does not go through that proxy. No Redis until a second node. One room stays on one node. No TURN.
- Tasks 1 through 8 run the Scala process on localhost and do not sign a token. Tasks 9 through 13 check the call on localhost against one `livekit-server` dev process. The public host above is deploy work.

## Field rules

- Email is stored lowercase and is unique. It is never returned by search and never shown on a card.
- Password is 10 to 200 characters. The hash is Argon2id. The plain password is not logged and not stored.
- Handle matches `^[a-z0-9_]{3,20}$`, is unique, and is immutable. Display name is 1 to 40 characters and may be duplicated.
- A group room name is 1 to 60 characters. The creator may change it. Other members may not. A direct room name is the other account's display name and is not stored as a separate editable name.
- Session cookie name is `vesper_session`. It is HttpOnly, SameSite=Lax, and Path=/. On localhost it is not Secure. It expires 14 days after sign-in and does not slide. Sign-out deletes the row. There is no password-reset email.
- Ids are random UUID strings. A client message id is required on every new message and is unique per author.

## Records

SQLite is the only record. The process is the only writer of the file. A command commits, then tells any open socket. A failed commit tells nobody.

- `accounts` — email, password hash, handle, display name
- `sessions` — cookie id, account, expiry
- `contact_requests` — from account, to account, pending or declined
- `contacts` — unordered pair, both accepted
- `bookmarks` — owner account, target account or target room
- `rooms` — creator, name, direct-pair flag, call mode
- `memberships` — room, account
- `invites` — room, from member, to contact, pending until accepted or revoked
- `messages` — room, author, body, client message id, kind
- `message_files` — message, stored id, original name, media type, byte size
- `deletion_requests` — message, requester, pending until accepted, declined, or cancelled

Message kinds are `text`, `call_started`, and `call_ended`. Call lines are not markdown.

A contact request to oneself is refused. A second pending request in the same direction returns the existing row. After decline, a new request may be sent. Accept inserts one contact row. Remove deletes that row and does not touch memberships.

A bookmark is unique per owner and target. Bookmarking oneself is refused. A room bookmark requires membership. An account bookmark may point at any account found in search.

An invite to a non-contact, to an existing member, or to oneself is refused. A second pending invite for the same room and account returns the existing row. Invites do not expire. The ninth membership is refused before the row is written. There is no table of public rooms.

The first open of a direct room, by either contact, inserts the room and both memberships in one transaction. The opener is the creator. A later open returns that room. The two accounts must already be contacts.

Posting a message with a client id that already exists for that author returns the stored row when the body is the same, and refuses when the body differs. The unique constraint is the check. A read-then-insert is not.

## Errors

One JSON shape: `{ "error": "<code>", "message": "<short>" }`.

| Situation | HTTP | code |
| --- | --- | --- |
| Missing or dead session, except register and sign-in | 401 | `unauthenticated` |
| Unknown email or wrong password | 401 | `denied` |
| Missing room, or a room the account is not in | 403 | `denied` |
| Bad handle, bad name, bad password length | 400 | `invalid` |
| Duplicate handle, duplicate email, room full, not a contact, message id reused with a different body | 409 | `conflict` |
| File over 25 MB | 413 | `too_large` |
| HTML, SVG, or an executable | 415 | `unsupported_type` |
| Signup or contact-request limit | 429 | `limited` |
| LiveKit secret missing, or the LiveKit port is closed, when a member accepts a ring | 503 | `unavailable` |

Unknown email and wrong password are the same status and the same code. A missing room and a non-member are the same status and the same code.

## HTTP

The Pekko process mounts these under `/api`. Register and sign-in are the only commands that run without a session.

- `GET /health` returns 200 and the text `ok`
- `POST /api/accounts` registers
- `POST /api/session` signs in
- `DELETE /api/session` signs out
- `PATCH /api/account` changes the display name
- `GET /api/accounts?q=` searches handle and display name
- `POST /api/contact-requests` and `POST /api/contact-requests/{id}/accept` and `.../decline`
- `GET /api/contact-requests` lists requests where the signed-in account is sender or recipient
- `GET /api/contacts` lists that account's contacts
- `DELETE /api/contacts/{accountId}` removes a contact
- `GET /api/bookmarks` lists that account's pins
- `POST /api/bookmarks` and `DELETE /api/bookmarks/{id}`
- `POST /api/rooms` creates a group room
- `POST /api/rooms/direct` with the other account id opens or creates the direct room
- `PATCH /api/rooms/{id}` renames, creator only
- `POST /api/rooms/{id}/invites`, `GET /api/invites`, `POST /api/invites/{id}/accept`, `POST /api/invites/{id}/revoke`
- `GET /api/rooms/{id}` returns the room, its members, and the call mode for a member
- `GET /api/rooms/{id}/messages?before=` returns one page
- `POST /api/rooms/{id}/messages` writes a text message
- `POST /api/rooms/{id}/messages/{id}/files` attaches one file
- `GET /api/files/{id}` downloads
- `DELETE /api/messages/{id}` deletes when the rules allow
- `POST /api/messages/{id}/deletion-request`, `POST /api/deletion-requests/{id}/accept`, `.../decline`, and `DELETE /api/deletion-requests/{id}` cancels

A message page holds 50 rows, newest first. `before` is the last message id the client has. It is not an offset.

The contact, request, bookmark, and invite lists contain only the signed-in account's rows. They never include an email. A direct-room pin uses the other member's display name. There is still no route that lists every room.

## WebSocket

`GET /ws` upgrades with the session cookie. The socket is live state only. It is not a second log. A missed push is repaired by reading the message page.

Client to server:

- `join` and `leave` for a room the account already belongs to
- `startCall` with mode `voice` or `video`, `acceptRing`, `declineRing`

Server to client:

- the committed message, after the row is stored
- `ring`, `callEnded`, and `roster` of accounts connected to that room
- one join token, and only after `acceptRing` passes the membership check
- `error` using the same codes as HTTP

There is no produce, consume, or DTLS command on this socket. Media signaling stays on LiveKit. A non-member is rejected before a token is signed. The ninth member is rejected the same way.

## Call

The room row mode is `idle`, `ringing`, `voice`, or `video`. Screen share does not change the mode and is allowed in both voice and video.

1. A member starts a call. If the mode is not `idle`, the start joins the existing call and does not open a second one. It does not write a second `call_started`.
2. The row moves to `ringing`, then to `voice` or `video`. A `call_started` message is committed before the ring is pushed. Its author is the starter.
3. Connected members other than the starter see an in-app ring. Members with no open socket see the log line when they next read the room. Nothing is emailed. The ring does not enable a camera or a microphone and does not mint a token.
4. Accept checks membership again and returns one token on the socket. The browser then connects to LiveKit. Decline leaves membership and the log in place and mints no token. Pekko does not create the LiveKit room through RoomService.
5. Voice publishes the microphone only. Video offers the camera and does not enable it until that member allows it. Screen share is another track on that LiveKit room and does not change the mode.
6. Mute, camera off, and stopping a share stay on the LiveKit connection. Our socket does not repeat them. Pekko does not see the media bytes.
7. The last joined member leaving, or a dead LiveKit node, commits one `call_ended` and sets the row to `idle`. The author of `call_ended` is the member whose leave ended it, or the starter if LiveKit died. A restart that finds a non-idle room writes that end line once and does not write it again. The Vesper room, the log, and the files remain. No recording is kept.

## Files

The handler checks size and type before writing. It stores the bytes under a temporary name, inserts the file row, then publishes the name. A failed insert deletes the temporary file. The download name is the original name with any path and line breaks removed. Fetch checks membership on every request. Deleting a message deletes its file rows in that transaction, then deletes the bytes.

Preview types are jpeg, png, gif, and webp only. Rejected extensions include `html`, `htm`, `svg`, `js`, `mjs`, `exe`, `dll`, `bat`, `cmd`, `com`, `msi`, `sh`, `jar`, `apk`, and `dmg`. Rejected sniffed types include `text/html`, `image/svg+xml`, and `application/javascript`. The browser's claimed type is not enough.

## Limits

- 5 registration attempts per client address per hour.
- 30 contact requests per account per day.
- 25 MB per file.
- 50 messages per page.
- 8 members per room.
- One open deletion request per message.
- A LiveKit join token lives 10 minutes.

These are fixed constants in this version, not a policy engine.

## Task list

Tasks are in `tasks/todo.md`. A task is done only when its acceptance checks pass, `mill server.test` passes, and `mill server.compile` succeeds. A task that touches `web/` is also done only when `npm run check` passes. Tasks 9 through 13 have passing automated checks. A two-browser run showed live remote audio tracks, mute, and a screen-share tile. Hearing by ear and the camera are still open.

### Phase 1: Accounts and contacts

- [ ] Task 1: Boot the server
- [ ] Task 2: Register, sign in, sign out
- [ ] Task 3: Search, contacts, and account bookmarks

### Checkpoint: Contacts

- [ ] Two accounts can become contacts
- [ ] A stranger cannot open a room from search

### Phase 2: Rooms

- [ ] Task 4: Group rooms and invites
- [ ] Task 5: The direct room

### Checkpoint: Rooms

- [ ] A contact pair shares one direct room
- [ ] A non-member cannot read a group room

### Phase 3: Log

- [ ] Task 6: Formatted messages
- [ ] Task 7: Files
- [ ] Task 8: Deletion

### Checkpoint: Log

- [ ] A direct room keeps a message and a file after both members leave
- [ ] A group-room deletion request does not delete until the creator accepts

### Phase 4: Call

- [ ] Task 9: Sign a LiveKit join token
- [ ] Task 10: Room socket, roster, and ring
- [ ] Task 11: Start, accept, and decline
- [ ] Task 12: Voice
- [ ] Task 13: Video, screen share, and leave

### Checkpoint: Conversation

- [ ] Two members hear and see each other on localhost
- [ ] Screen share is visible to the other member
- [ ] The last leave ends the call and keeps the room

## Not doing

- Pekko Cluster, a second LiveKit node, and Redis. The product server is Pekko. ADR 0006.
- Separate direct messages, public room lists, block lists, and password-reset email.
- Email or phone push, recording, TURN, egress, and SIP. The LiveKit host in the architecture section is the deployment.
- HTML, SVG, and executable uploads, raw HTML in messages, and end-to-end encryption.
- Mobile apps, rooms larger than 8 members, and a second LiveKit node.

## Risks and mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| The LiveKit binary is down | High | Pekko still serves the log. It refuses a new token. No mediasoup fallback. |
| The contact book slips and the call never ships | High | Tasks 1 to 8 have checkpoints, and task 12 is the success test. Do not add a feature past this list. |
| ICE works on localhost and fails on the public host | High | Open UDP 50000–60000 and TCP 7881 on that host. Do not add TURN to paper over a closed range. |
| A group-room author expects to delete their own message | Medium | The glossary says they cannot. They file a deletion request. |
| Open registration plus account search gets spammed | Medium | Decline exists. The limits above are fixed. This is not a moderation product. |
| Pause, close, or delete forgets the other side | High | Voice, video, and deletion tasks check the second member. |
| An implementer puts media signaling on our socket | High | ADR 0006. The socket carries join, leave, start, accept, decline, the roster, the ring, the token, and a stored file. LiveKit carries the media. |

## Open questions

None that block the call tasks. The token lifetime is 10 minutes. The public LiveKit host in the architecture section is deploy work and is not part of tasks 9 through 13. The localhost check runs one `livekit-server` dev process.
