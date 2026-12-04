# Vesper tasks

> **Superseded in part.** The current contract is [`tasks/rebuild-spec.md`](rebuild-spec.md). Where this file and the spec disagree, the spec wins, especially for the call, presence, the socket, configuration and the web app. Call presence is decided by LiveKit webhooks, as described in ADR 0007. The review of the first implementation and the remaining gaps are in [`docs/review-2026-12.md`](../docs/review-2026-12.md). The task list below is kept as history.

Plan: `tasks/plan.md` is the contract for accounts, contacts, rooms, the log, and the call. Terms: `GLOSSARY.md`. Server: `docs/pekko.md` and ADR 0006. Do not add features the plan lists under Not doing. Tasks 9 through 13 are the LiveKit call. The automated checks passed. A two-browser run showed remote audio at the sender's tone, a camera tile, a screen-share tile, mute, decline, and last leave. A human has not scored speech. The human-review lines and the check that `server.run` stays up with no `livekit-server` process stay open.

## Task 1: Boot the server

**Description:** Create the git repository if it is missing, and a Pekko HTTP process on port 8080. Scala 3, Java 17 or newer, Mill. The process opens one SQLite file with foreign keys and WAL, and it is the only writer. `GET /health` answers before any account route exists. No browser UI, no room actor, and no LiveKit dependency.

**Acceptance criteria:**

- [x] `GET /health` returns 200 and the text `ok`
- [x] The process creates the SQLite file when it is missing
- [x] Stopping the process releases the file so a second start can open it

**Verification:**

- [x] `mill server.test` passes
- [x] `mill server.compile` succeeds
- [x] Manual check: the health URL returns success, and a second start opens the same file

**Dependencies:** None

**Files likely touched:**

- `build.mill`
- `server/src/com/worxbend/vesper/App.scala`
- `server/src/com/worxbend/vesper/Store.scala`
- `server/test/src/com/worxbend/vesper/HealthTests.scala`

**Estimated scope:** M

## Task 2: Register, sign in, sign out

**Description:** An account is an email, an Argon2id password, a unique handle, and an editable display name, under the field rules in the plan. The session cookie is `vesper_session`, HttpOnly, SameSite=Lax, and it expires 14 days after sign-in. The Vite app on port 5173 proxies `/api` to the Pekko process on port 8080. There is no password-reset email and no LiveKit token.

**Acceptance criteria:**

- [x] A new email and unused handle can register, sign in, and see the account
- [x] A handle outside `^[a-z0-9_]{3,20}$`, or a password outside 10 to 200 characters, is `invalid`
- [x] Unknown email and wrong password are both 401 `denied`
- [x] The sixth registration from one address in an hour is 429 `limited`
- [x] Sign out deletes the session row and the old cookie fails

**Verification:**

- [x] `mill server.test` covers duplicate handle, wrong password, and sign out
- [x] `mill server.compile` succeeds
- [x] `npm run check` passes
- [x] Manual check: sign in, refresh, sign out, refresh returns to sign in

**Dependencies:** Task 1

**Files likely touched:**

- `server/src/com/worxbend/vesper/account/AccountRoutes.scala`
- `server/src/com/worxbend/vesper/account/Sessions.scala`
- `web/index.html`
- `server/test/src/com/worxbend/vesper/account/AccountTests.scala`

**Estimated scope:** M

## Task 3: Search, contacts, and account bookmarks

**Description:** Search matches handle and display name and never returns email. A hit can become a contact request or a private bookmark. Both accounts must accept before they are contacts. A request can be declined. Removing a contact does nothing to rooms. A bookmark on a non-contact opens the card and a contact request. No notice is sent.

**Acceptance criteria:**

- [x] Search JSON contains handle and display name only, never email
- [x] A request to oneself is refused, and a second pending request returns the same row
- [x] A one-sided request cannot open a direct room
- [x] The 31st contact request in a day is 429 `limited`
- [x] Decline, remove, and bookmark send no notice to the other account

**Verification:**

- [x] `mill server.test` covers search, accept, decline, remove, and bookmark
- [x] `mill server.compile` succeeds
- [x] `npm run check` passes
- [x] Manual check: two browsers, request, accept, and a bookmark on a third account that only opens the card

**Dependencies:** Task 2

**Files likely touched:**

- `server/src/com/worxbend/vesper/contact/ContactRoutes.scala`
- `server/src/com/worxbend/vesper/contact/Contacts.scala`
- `web/src/people.ts`
- `server/test/src/com/worxbend/vesper/contact/ContactTests.scala`

**Estimated scope:** M

## Checkpoint: After Tasks 1-3

- [x] `mill server.test` passes and `mill server.compile` succeeds
- [x] Two accounts can become contacts
- [x] Search cannot reveal an email
- [ ] Review with a human before rooms

## Task 4: Group rooms and invites

**Description:** A signed-in account creates a group room and may rename it. Any member may invite a contact. The invite waits until accepted or revoked. The link does not admit a non-member. The room stops at 8 members. There is no list of all rooms. A member may bookmark that room.

**Acceptance criteria:**

- [x] A non-member and a missing room are both 403 `denied`
- [x] An invite to a non-contact is refused, and a second pending invite returns the same row
- [x] The ninth member is refused and not stored
- [x] There is no route that lists every room

**Verification:**

- [x] `mill server.test` covers non-member read, non-contact invite, revoke, and the cap
- [x] `mill server.compile` succeeds
- [x] `npm run check` passes
- [x] Manual check: two contacts, one invite, accept, both see the room name

**Dependencies:** Task 3

**Files likely touched:**

- `server/src/com/worxbend/vesper/room/RoomRoutes.scala`
- `server/src/com/worxbend/vesper/room/Rooms.scala`
- `web/src/room.ts`
- `server/test/src/com/worxbend/vesper/room/RoomTests.scala`

**Estimated scope:** M

## Task 5: The direct room

**Description:** Each contact pair has one direct room. The first open creates it and makes both contacts members, with no second invite. Later opens return that room. Opening it does not start a call. Declining a later ring must not delete it. Removing the contact leaves both memberships in place.

**Acceptance criteria:**

- [x] The first open inserts the room and both memberships in one transaction, and the opener is the creator
- [x] A later open by either contact returns the same room id and does not start a call
- [x] Removing the contact leaves the room memberships

**Verification:**

- [x] `mill server.test` covers create-once, reopen, and remove-contact
- [x] `mill server.compile` succeeds
- [x] Manual check: both browsers land in the same direct room

**Dependencies:** Task 4

**Files likely touched:**

- `server/src/com/worxbend/vesper/room/Rooms.scala`
- `web/src/room.ts`
- `server/test/src/com/worxbend/vesper/room/DirectRoomTests.scala`

**Estimated scope:** M

## Checkpoint: After Tasks 4-5

- [x] `mill server.test` passes and `mill server.compile` succeeds
- [x] A contact pair shares one direct room
- [x] A non-member cannot read a group room
- [ ] Review with a human before the log

## Task 6: Formatted messages

**Description:** Members write messages on a room log. The text is markdown, limited to bold, italic, strike, code, links, and lists, and it is rendered without raw HTML. The row commits before any later socket push. This task has no WebSocket yet. The log remains when the room is empty. Non-members cannot read it.

**Acceptance criteria:**

- [x] A member sees messages after leaving and coming back
- [x] A page is 50 messages, newest first, and `before` is a message id
- [x] The same client message id and the same body returns the stored row, and a different body is 409 `conflict`
- [x] Raw HTML in the source is not executed in the page
- [x] A non-member cannot read or write the log

**Verification:**

- [x] `mill server.test` covers non-member read, the idempotent client id, and stored markdown
- [x] `npm run check` passes
- [x] Manual check: a bold word renders, and a pasted script tag does not run

**Dependencies:** Task 5

**Files likely touched:**

- `server/src/com/worxbend/vesper/message/MessageRoutes.scala`
- `server/src/com/worxbend/vesper/message/Messages.scala`
- `web/src/log.ts`
- `server/test/src/com/worxbend/vesper/message/MessageTests.scala`

**Estimated scope:** M

## Task 7: Files

**Description:** A member may attach one file of at most 25 MB to a message. jpeg, png, gif, and webp preview in the log. Other allowed files download with their name. HTML and executables are rejected. Every download checks membership. Deleting the message deletes the file. The handler writes a temporary name, inserts the row, then publishes the name.

**Acceptance criteria:**

- [x] A png previews for the other member
- [x] An html upload and an svg upload are 415 `unsupported_type` and are not stored
- [x] A file over 25 MB is 413 `too_large`
- [x] Bytes are stored under a generated id, and a failed insert leaves no published file
- [x] A non-member cannot fetch the file URL

**Verification:**

- [x] `mill server.test` covers type reject, size reject, and non-member fetch
- [x] `mill server.compile` succeeds
- [x] Manual check: two members see the image, and a third account gets a refusal

**Dependencies:** Task 6

**Files likely touched:**

- `server/src/com/worxbend/vesper/file/FileRoutes.scala`
- `server/src/com/worxbend/vesper/file/Files.scala`
- `web/src/log.ts`
- `server/test/src/com/worxbend/vesper/file/FileTests.scala`

**Estimated scope:** M

## Task 8: Deletion

**Description:** In a direct room, either member may delete any message. In a group room, only the creator may delete. Another member files one deletion request on that message. Only the requester and the creator see it. Accept deletes the message and its files. Decline and cancel leave the message.

**Acceptance criteria:**

- [x] A group-room author cannot delete their own message directly
- [x] Accepting the request removes the message and the file
- [x] A second member does not create a second request on the same message

**Verification:**

- [x] `mill server.test` covers direct delete, request, accept, decline, and cancel
- [x] `mill server.compile` succeeds
- [x] Manual check: the creator accepts a request and the other member sees the message gone

**Dependencies:** Task 7

**Files likely touched:**

- `server/src/com/worxbend/vesper/message/Messages.scala`
- `web/src/log.ts`
- `server/test/src/com/worxbend/vesper/message/DeletionTests.scala`

**Estimated scope:** M

## Checkpoint: After Tasks 6-8

- [x] `mill server.test` passes and `mill server.compile` succeeds
- [x] The direct room keeps a message and a file after both members leave
- [x] A deletion request does not delete until the creator accepts
- [ ] Review with a human before the call

## Task 9: Sign a LiveKit join token

**Description:** Add `io.livekit:livekit-server` 0.10.0 and sign a join token with that library. The identity is the account id. The LiveKit room name is the Vesper room id. The grants are room join, publish, and subscribe. The token lives 10 minutes. The API secret stays in the Pekko process and is read from the environment. `server.run` does not start `livekit-server`, does not call RoomService, and does not open a media socket. A later manual check runs one official `livekit-server` process in dev mode on `127.0.0.1`. That binary is not part of this task's test.

**Acceptance criteria:**

- [x] A signed token verifies with the same secret and fails with a different secret
- [x] The token identity is the account id and the room name is the Vesper room id
- [x] The grants are room join, publish, and subscribe, and the lifetime is 10 minutes
- [x] The server process does not spawn `livekit-server`

**Verification:**

- [x] `mill server.test` covers the claims, the lifetime, and a wrong secret
- [x] `mill server.compile` succeeds
- [ ] Manual check: `server.run` stays up while no `livekit-server` process is running

**Dependencies:** Task 8

**Files likely touched:**

- `build.mill`
- `server/src/com/worxbend/vesper/call/JoinToken.scala`
- `server/test/src/com/worxbend/vesper/call/JoinTokenTests.scala`

**Estimated scope:** S

## Task 10: Room socket, roster, and ring

**Description:** `GET /ws` upgrades with the session cookie. The first room command requires membership. A non-member is closed before any token is signed. The room actor, from `pekko-actor-typed` 2.0.0, keeps the connected accounts and the call mode. It does not keep messages. HTTP handlers do not take an `ActorRef`. The socket carries join, leave, the roster, and later the ring. It does not carry produce, consume, or DTLS. A committed message is pushed after the row is stored. A missed push is repaired by reading the message page.

**Acceptance criteria:**

- [x] A missing session or a non-member is closed before a token is signed
- [x] Two joined members both receive one committed message
- [x] A commit that fails pushes nothing
- [x] The socket has no produce, consume, or DTLS command

**Verification:**

- [x] `mill server.test` covers the closed socket, the two receivers, and a failed commit
- [x] `mill server.compile` succeeds
- [x] `npm run check` passes

**Dependencies:** Task 9

**Files likely touched:**

- `build.mill`
- `server/src/com/worxbend/vesper/socket/RoomSocket.scala`
- `server/test/src/com/worxbend/vesper/socket/RoomSocketTests.scala`
- `web/src/socket.ts`

**Estimated scope:** M

## Task 11: Start, accept, and decline

**Description:** Any member starts one call, voice or video. The room row moves from `idle` to `ringing`, then to that mode, and one `call_started` row is committed before the ring is pushed. Connected members other than the starter see the ring. The ring does not enable a camera or a microphone, and it mints no token. Decline leaves the membership, the room, and the log in place and mints no token. Accept checks membership again and returns one token on this socket. A second start while the call is up joins that call and does not write a second `call_started`. A non-member receives no token. Pekko does not create the LiveKit room through RoomService. The LiveKit room appears when the first accepted member connects.

**Acceptance criteria:**

- [x] The starter is not rung, and decline mints no token and removes no member
- [x] Accept returns a token only after the membership check
- [x] A second start does not write a second `call_started` and does not change the mode
- [x] A non-member and a missing room are both refused and receive no token

**Verification:**

- [x] `mill server.test` covers start, decline, accept, the second start, and the non-member
- [x] `mill server.compile` succeeds
- [x] `npm run check` passes

**Dependencies:** Task 10

**Files likely touched:**

- `server/src/com/worxbend/vesper/call/Calls.scala`
- `server/test/src/com/worxbend/vesper/call/CallTests.scala`
- `web/src/call.ts`

**Estimated scope:** M

## Task 12: Voice

**Description:** The browser joins with a LiveKit client SDK and the accepted token. Voice publishes the microphone only. The other member can hear the speaker. Screen share and the camera stay off in this task. The log shows `call_started` with mode `voice`, then one `call_ended` when the last joined member leaves. The manual check uses one `livekit-server` dev process on `127.0.0.1` and two browsers. Pekko still does not see the audio bytes.

**Acceptance criteria:**

- [x] The second member hears the first
- [x] Voice publishes no camera track
- [x] Decline does not open a LiveKit connection
- [x] The log shows `call_started` with mode `voice`, then `call_ended`

**Verification:**

- [x] `mill server.test` covers the voice log lines and a declined ring
- [x] `npm run check` passes
- [ ] Manual check: two browsers, two members, speech is audible one way and then both ways

**Dependencies:** Task 11

**Files likely touched:**

- `web/package.json`
- `web/src/call.ts`
- `server/test/src/com/worxbend/vesper/call/CallTests.scala`

**Estimated scope:** M

## Task 13: Video, screen share, and leave

**Description:** A video start offers the camera and does not enable it until that member allows it. Screen share is another track on the same LiveKit room. It does not change the call mode. Mute, camera off, and stopping a share stay on the LiveKit connection. Our socket does not repeat them. The last joined member leaving commits one `call_ended` and sets the room row to `idle`. The room, the log, and the files remain. A restart that finds a non-idle room writes that end line once. A dead LiveKit node makes Pekko refuse a new token and does not drop the log. No recording is kept.

**Acceptance criteria:**

- [x] The other member sees the camera only after it is allowed
- [x] Screen share is a separate tile from the camera and does not change the call mode
- [x] Mute on one browser silences that member on the other
- [x] The last leave keeps the room, the log, and the files, and a restart writes `call_ended` once

**Verification:**

- [x] `mill server.test` covers the mode, the single end line, and the restart
- [x] `mill server.compile` succeeds
- [x] `npm run check` passes
- [x] Manual check: camera, a shared window, mute, and leave match on the other browser

**Dependencies:** Task 12

**Files likely touched:**

- `server/src/com/worxbend/vesper/call/Calls.scala`
- `web/src/call.ts`
- `server/test/src/com/worxbend/vesper/call/CallTests.scala`

**Estimated scope:** M

## Checkpoint: Conversation

- [x] `mill server.test` passes and `mill server.compile` succeeds
- [x] Two members on localhost hear each other, see a camera, and see a shared screen
- [x] Decline, mute, and last leave match the glossary
- [x] The room still rejects a ninth member
- [ ] Review with a human before any TURN or deploy work

## Task 14: Keep the call when the page changes

**Description:** Leaving the room page keeps the call-room socket and the LiveKit room. Leave call still drops only the local media. Sign-out drops the call.

**Acceptance criteria:**

- [x] A hash change during a joined call does not drop the LiveKit room and does not send leave for that room
- [x] Leave call drops the media and clears the held room
- [x] Sign-out holds no room
- [ ] Come back to the room and press Leave call (the earlier People check covered accept; this button was not pressed again this turn)

**Verification:**

- [x] `node --test src/socket.test.ts` covers the held rooms
- [ ] A browser walk this turn

**Dependencies:** Task 13

**Files likely touched:** `web/src/socket.ts`, `web/src/call.ts`, `web/src/main.ts`, `web/src/room.ts`

**Estimated scope:** M

## Task 15: Ring an open page

**Description:** Every open connection of a member, except the starter, receives one ring. The connection is not added to the room roster. Account, People, and Rooms show Accept and Decline. Accept joins and opens the room. Decline sends no token.

**Acceptance criteria:**

- [x] An open page that has not joined the room still receives the ring
- [x] Decline mints no token
- [x] A non-member receives nothing
- [x] Accept from People opens the room (confirmed earlier by the user)

**Verification:**

- [x] `RoomSocketTests` covered the ring before this turn
- [ ] `mill server.test` was not re-run this turn

**Dependencies:** Task 14

**Files likely touched:** `server/src/com/worxbend/vesper/socket/RoomHub.scala`, `web/src/ring-banner.ts`, `web/src/main.ts`

**Estimated scope:** M

## Task 16: One tile per camera

**Description:** Each LiveKit camera is its own tile. The local tile is muted. A screen share is a separate tile and does not change the call mode.

**Acceptance criteria:**

- [x] Two remote cameras keep two tiles when one is removed
- [x] The local camera tile is muted and names the member
- [x] A screen share uses its own key
- [ ] Two browsers show both cameras (not walked this turn)

**Verification:**

- [x] `node --test src/stage.test.ts` passes
- [ ] A two-browser camera check

**Dependencies:** Task 15

**Files likely touched:** `web/src/stage.ts`, `web/src/stage-live.ts`, `web/src/call-view.ts`

**Estimated scope:** M

## Task 17: Roster marks

**Description:** A member in the roster is marked "here". A LiveKit participant is marked "in the call". An account that is not a member does not gain a row.

**Acceptance criteria:**

- [x] The mark text is "here", "in the call", or "here, in the call"
- [x] An id that is not a member does not become a row
- [ ] The other open member sees the mark change without a reload (not walked this turn)

**Verification:**

- [x] `node --test src/room.test.ts` covers the mark text
- [ ] A two-browser roster check

**Dependencies:** Task 15

**Files likely touched:** `web/src/room.ts`, `web/src/stage-live.ts`, `web/src/style.css`

**Estimated scope:** S

## Task 18: File frame

**Description:** After a file row is stored, joined sockets receive one file frame. The client adds it to the existing message. A missing row is left unchanged. A duplicate file id does not add a second preview. The posted message frame still has no files.

**Acceptance criteria:**

- [x] A file frame attaches to the existing row
- [x] A missing row is not invented
- [x] The same file id is not added twice
- [ ] The other member sees a new image without reload (not walked this turn)
- [ ] `mill server.test` covers a rejected upload pushing nothing (not run this turn)

**Verification:**

- [x] `node --test src/log.test.ts` covers the frame
- [x] `./mill server.compile` succeeds
- [ ] `./mill server.test` was not run

**Dependencies:** Task 8

**Files likely touched:** `server/src/com/worxbend/vesper/file/FileRoutes.scala`, `server/src/com/worxbend/vesper/socket/RoomHub.scala`, `web/src/log.ts`

**Estimated scope:** M

## Task 19: Format buttons

**Description:** Bold, italic, strike, code, link, and bullet wrap the textarea selection with the existing markdown. An empty selection leaves the caret between the markers. The buttons do not submit the form. Pasted HTML stays text.

**Acceptance criteria:**

- [x] An empty bold selection inserts the markers and leaves the caret between them
- [x] A link selection leaves the caret at the start of the URL
- [x] An empty bullet inserts "- " and a selection is prefixed with "- "
- [ ] A browser check that the buttons do not send the form (not walked this turn)

**Verification:**

- [x] `node --test src/log.test.ts` covers the caret
- [ ] A browser check

**Dependencies:** Task 8

**Files likely touched:** `web/src/log.ts`, `web/src/style.css`

**Estimated scope:** S

## Task 20: Join call

**Description:** While a call is up and this member is outside it, Start voice and Start video are hidden and Join call is shown. Joining sends the same start and accept commands as those buttons, using the live mode. A member who is in the call, or still connecting, sees neither start nor Join. Accept and Decline stay when the ring is theirs.

**Acceptance criteria:**

- [x] Join is the action only when the call is up and this member is outside it
- [x] A ring, roster, or call_started for another room does not open this call
- [x] Start voice and Start video stay the control labels
- [ ] A second start on a live call writes no second call_started (existing server behavior, not re-run this turn)

**Verification:**

- [x] `node --test src/call.test.ts` covers the action and the other room
- [ ] A two-browser join check

**Dependencies:** Task 15

**Files likely touched:** `web/src/call.ts`, `web/src/call-view.ts`, `web/src/room.ts`

**Estimated scope:** S

## Task 21: Quality pass

**Description:** Review the diff for tasks 14 through 20. Correct the stale plan sentence that said tasks 9 through 13 were not implemented. Leave the six open v1 lines unchecked.

**Acceptance criteria:**

- [x] `tasks/plan.md` no longer says tasks 9 through 13 are unimplemented
- [x] Tasks 14 through 21 are appended here
- [x] The six open v1 lines stay open
- [x] No whole-repo restyle

**Verification:**

- [x] `npx tsc --noEmit` from `web/` passes
- [x] `node --test` for room, log, call, socket, and stage passes: 105 tests
- [x] `./mill server.compile` succeeds
- [ ] `./mill server.test` was not run
- [ ] A two-browser walk was not run

**Dependencies:** Tasks 14 through 20

**Files likely touched:** `tasks/plan.md`, `tasks/todo.md`

**Estimated scope:** S
