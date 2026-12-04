# Spec: Pekko for the live room

Status: the server shape in ADR 0006. Tasks 1 through 8 in `tasks/todo.md` are this server. Tasks 9 through 13 are stopped. Where this file disagrees with `GLOSSARY.md`, the glossary wins.

## Assumptions

1. The Scala process stays one machine and does not join Pekko Cluster. The LiveKit process is a separate host with a public IP. No TURN block.
2. The browser is the only client. No mobile app.
3. Pekko 2.0.0 is the server runtime. It is published for Scala 2.13 and Scala 3, and it requires Java 17 or newer. This repo uses Scala 3.
4. LiveKit's official server carries the call. It is one Go process, image `livekit/livekit-server`, on Pion. We run it and we do not fork it. Pekko signs join tokens with `io.livekit:livekit-server` and does nothing else to that server. The browser joins, publishes, and subscribes. There is no Rust process.
5. SQLite stays the durable store, and message text stays markdown rendered without raw HTML. Both are already in `tasks/plan.md`. Replacing SQLite with PostgreSQL waits until one writer on one file is no longer enough, and it is asked for first.
6. Session stays an HttpOnly, SameSite cookie. Passwords stay Argon2id. There is still no password-reset mailer.

Correct these before implementation. The product rules in `GLOSSARY.md`, `docs/ideas/vesper.md`, and ADR 0002, ADR 0003, and ADR 0004 are not assumptions. They are already decided.

## Objective

Give the standing room a server that can keep a log, push it to open members, and admit a member to a LiveKit call of at most 8, without making the actor system the database or the media server.

An account can register, become a contact, enter a room, write a message, upload a file within ADR 0003, and join voice or video. The success test is unchanged: two members finish a conversation they would otherwise have put on Meet.

## What runs where

| Piece | Owns | Does not own |
| --- | --- | --- |
| Pekko HTTP | Cookie session, account and contact commands, history reads, file bytes, WebSocket upgrade, LiveKit join tokens | Video bytes, LiveKit's media signaling |
| Room actor | Connected members of one room, call mode, push after a committed row | The message log, membership rights |
| Connection actor | One WebSocket. The only push path to that socket | Any row |
| SQLite | Accounts, sessions, contacts, bookmarks, rooms, memberships, invites, messages, files metadata, deletion requests, call open or closed | Live sockets |
| LiveKit server | Media and LiveKit's own signaling for one call. Go, on Pion | Accounts, the log, the ring, who may join |
| Local file directory | File bytes on this machine | Who may read them |

Build order when the tasks are rewritten: accounts and the database, then contacts and rooms, then the log and files, then the WebSocket and room actor, then the call. The call is last and is still the success test.

## Processes

One OS process runs the Pekko `ActorSystem`, Pekko HTTP, and the SQLite file. It binds one port on localhost. It is the only writer of that file.

A call does not start a mediasoup worker. Pekko checks membership, then signs a join token. The browser connects to LiveKit with that token and speaks LiveKit's signaling itself. Pekko does not call RoomService. The first client to connect creates the LiveKit room. Pekko never sees the video bytes.

The LiveKit process is one container of `livekit/livekit-server` on a host with a public IP, using Docker host networking. UDP 50000–60000 is the video. TCP 7881 is the fallback when a client cannot use UDP. TCP 7880 is behind TLS on 443 so the browser can open `wss://`. That proxy carries the setup connection only. One API key and secret are in the LiveKit config, and Pekko signs with that secret. Redis stays off until a second node. One room stays on one node. Egress, SIP, agent dispatch, and TURN stay off.

Stopping Pekko does not have to stop LiveKit. A dead LiveKit node ends the call and leaves the log in place. The next start creates no media history.

## Actors

Use the typed actor API. One guardian starts nothing until a socket needs it.

A room actor exists only while at least one connection is joined or a call is open. Its name is the room id. It keeps the set of connected accounts and the call mode (`idle`, `ringing`, `voice`, `video`). It does not keep messages, and it does not keep a mediasoup router id.

A connection actor exists for one upgraded WebSocket. It knows the account id and the room ids that socket has joined. Push to a browser goes through this actor and no other path. When the socket closes, the actor stops and the room actor drops that account.

A restart of a room actor builds an empty live set, reattaches sockets that still exist, and reads call state from the room row. In-memory state is gone on restart. That is acceptable because the row is the record. Pekko Persistence is not added to paper over a restart.

Presence is that live set. An account is in the room, for the ring and the roster, only while a connection actor for that account is joined. Cluster membership is a different thing and is not used as presence.

There is no actor per message, per file, or per account at rest.

## Durable rows

SQLite is the record. A command that changes the record commits, then tells the room actor. A failed commit tells nobody. Message text is markdown. The renderer does not pass raw HTML through.

Tables, named as the glossary names them:

- `accounts` — email, Argon2id password hash, unique handle, display name
- `sessions` — cookie id, account, expiry
- `contact_requests` and `contacts`
- `bookmarks` — private to one account
- `rooms` — creator, member cap 8, direct-pair flag, call mode
- `memberships` and `invites`
- `messages` — room, author, body, client message id, kind (`text`, `call_started`, `call_ended`)
- `message_files`
- `deletion_requests`

Search reads handle and display name and never returns email. A direct room is the one room for a contact pair. The first open inserts that room and both memberships in one transaction. Starting a call is a later command and does not create a second room. Declining the ring does not delete the room.

The client message id is unique per author. A retry of the same id and the same body returns the row already stored. The same id with a different body is refused. The unique constraint is the claim. A read-then-insert is not.

Call start and call end are messages, so the log keeps them after the actor is gone. The room row stores the open mode so a restart can write the end line once. Recording is still out.

## HTTP

Pekko HTTP serves the browser on one origin. The session cookie is checked before a handler runs. A missing or dead cookie is the same refusal as a signed-out account.

Commands, all after that check except register and sign-in:

- Register, sign in, sign out
- Search accounts
- Contact request, accept, decline, remove
- Bookmark add and remove
- Create a group room, invite a contact, accept an invite, revoke an invite
- Read one room's log, newest page first
- Upload and fetch a file
- Delete a message, or file and resolve a deletion request

A list of messages is paged. The page is a cursor from the last message id the client has, not an offset.

Errors use one shape: a code and a short message. Unknown email and wrong password return the same code. A non-member and a missing room return the same code, so a guess learns nothing. Validation of browser input happens in the HTTP layer. Code inside the process trusts a value that layer already accepted.

File bytes follow ADR 0003. The limit is 25 MB. jpeg, png, gif, and webp may be marked for preview. HTML and executables are refused. The handler writes the bytes under a temporary name, inserts the file row, then publishes the name. A failed insert deletes the temporary file. Fetch checks membership on every request. The directory is not a public host. Deleting a message deletes its file rows in that transaction, then deletes the bytes. A leftover file with no row is waste and may be removed. A row that still exists must still have its bytes.

The S3-compatible bucket is the same put, get, and delete once the process leaves this machine. It is not this version.

## WebSocket

The upgrade requires the session cookie. The first room command requires membership. A non-member is rejected before any token is requested. The ninth member is rejected the same way.

The socket carries live commands only:

- Join and leave a room the account already belongs to
- A text message whose row was just committed, or the commit request itself
- Start a call, accept the ring, decline the ring

The server push is the committed message, the roster, and the ring. The ring goes only to connection actors joined to that room. It does not enable a camera or a microphone. Accepting the ring is what makes Pekko mint a token. The token comes back on this socket or on the HTTP response for that accept. Media signaling stays on LiveKit after that.

Delivery to a live socket is at most once. A client that misses a push reads the log page. The socket is not a second log.

## Call

Voice and video are the two modes of the one call. Any member may start it. Screen share is another track on that LiveKit room, not a second call.

1. The room row moves to `ringing`, and a `call_started` message is committed with the mode.
2. The room actor rings the connected members. No token is minted for a member who has not accepted.
3. On accept, Pekko checks membership again and signs a short-lived token with room join, publish, and subscribe grants for that account id and that room id. The LiveKit API secret stays in the Pekko process. Pekko does not create the room through RoomService.
4. The browser connects to LiveKit with the token and a LiveKit client SDK. That SDK joins, publishes, and subscribes. Mute, camera, and screen share stay on that connection. Our socket does not repeat them, and Pekko does not see the video bytes.
5. The last joined member leaving commits `call_ended` and sets the room row back to idle. No recording is kept. A removed member gets no second token. Self-hosted LiveKit does not revoke a token that was already issued, so the TTL stays short.

The video path is the public host above, not the Scala process. TURN stays off. TCP 7881 is the fallback for a client that cannot use UDP.

## Failure

A down room actor is restarted by its supervisor. The log is intact. The call ends through the room row, as above.

A down LiveKit node ends the call and does not end Pekko. Pekko then refuses new tokens and does not drop the log.

SQLite being unavailable refuses commands that write or read. The process does not pretend a message was stored. A second Pekko process must not open the same file.

Split-brain, cluster sharding, Artery remoting, and serializer rollouts are out. They become the work the moment a second Pekko node sits on this path. Do not enable them to "be ready".

## Project structure

```
build.mill                 Mill build. Scala 3. Java 17 or newer.
server/src                 Pekko process. Package com.worxbend.vesper
server/test                MUnit tests
web/                       Browser. A LiveKit client SDK joins the call.
docs/pekko.md              This spec
docs/adr/0006-livekit-for-the-call.md
```

Tasks 1 through 13 are on disk. A two-browser run showed live remote audio tracks, mute, and a screen-share tile. Hearing by ear and the camera have not been scored.

Modules inside `server`, in dependency order: `account`, `contact`, `room`, `message`, `file`, `socket`, `call`. `call` depends on `io.livekit:livekit-server` and does not link the Go server. `message` does not depend on `call`. No module reaches into another module's tables except through that module's functions.

## Code style

Scala follows worxbend style. Types and opaque ids use UpperCamelCase. Methods use lowerCamelCase. Public members have explicit result types. Domain ids are opaque. Closed sets are sealed enums. A case class is data and has no `var`. No default arguments, no `null`, no `return`, no `Option#get`. A failure the caller must handle is `Either`. An exception is a defect or a failed start.

Pekko typed actors are the live-room concurrency. Ox is the worxbend default for other new concurrency and is not a second runtime beside these actors. Pekko Cluster is not the way to get distribution in this version.

The room's commands are a sealed enum. One sketch of that shape:

```scala
enum CallMode:
  case Idle, Ringing, Voice, Video

enum RoomCommand:
  case Join(accountId: AccountId, connection: ActorRef[ConnectionPush])
  case Leave(accountId: AccountId)
  case Committed(message: MessageRow)
  case StartCall(accountId: AccountId, mode: CallMode)
```

`ActorRef` stays inside `socket` and `room`. HTTP handlers do not take one.

## Commands

The Mill module is `server`. Commands:

```
mill server.compile
mill server.test
mill server.run
```

`server.run` serves a health check and opens the SQLite file. It does not start LiveKit. Stopping it releases the file. The LiveKit binary is a separate run command, added with the call task.

## Testing

MUnit. One scenario per test. The actor testkit drives a room actor without a browser.

- A duplicate client message id and the same body returns one row. A different body is refused.
- A commit failure pushes nothing.
- A non-member socket is closed before a token is requested.
- Two joined connection actors both receive a committed message.
- A direct-room delete by either member removes the file row. A group-room delete by a non-creator does not.
- Restarting the room actor with an open call row writes one `call_ended` and does not duplicate it.

A browser check of voice on localhost waits for the call task. It is the success test, not a unit test.

## Boundaries

Always:

- Use the glossary names. Account, handle, room, member, contact, invite, call, message, deletion request.
- Commit the row before the push.
- Check the session, then membership, then the cap of 8, before a token is minted.
- Keep file fetch behind a membership check.

Ask first:

- Enabling Pekko Cluster, Persistence, or Artery.
- Replacing SQLite with PostgreSQL, or putting file bytes in object storage.
- A second LiveKit node, Redis, TURN, egress, or SIP.
- Changing ADR 0002, ADR 0003, or ADR 0004.

Never:

- Put the LiveKit API secret in the browser or a mobile client. The secret stays in the Pekko process.
- Speak LiveKit's media socket from Pekko, call RoomService, or hand-roll the token grant instead of `io.livekit:livekit-server`.
- Add a Rust process, or a Go process of ours, beside the upstream LiveKit server.
- Store the message log in an actor mailbox or a Pekko journal.
- Send file bytes over actor remoting.
- Let the room link admit a non-member.
- Turn on a camera or microphone from the ring.
- Start a mediasoup worker, or carry produce, consume, or DTLS on our socket.

## Success criteria

- One Pekko process on Scala 3 and Pekko 2.0 passes a health check against the SQLite file, and stopping it releases that file.
- Two accounts can become contacts, share a room, and see a committed message on both open sockets.
- A third account that was not invited cannot read that log and receives no LiveKit token.
- A file over 25 MB, and an HTML file, are refused. A deleted message no longer has fetchable bytes.
- A voice call between two members on localhost is carried by one LiveKit node, Pekko minted the token, and the log shows the start and the end.
- The process runs with Cluster disabled.

## Open questions

None that block acceptance. Markdown without raw HTML is the closed plan's text rule.

## Sources

Pekko 2.0.0 requires Java 17 or newer and is published for Scala 2.13 and Scala 3: [Pekko 2.0.0 release notes](https://pekko.apache.org/docs/pekko/current/release-notes/releases-2.0.html). LiveKit's server is Go: [livekit-server](https://pkg.go.dev/github.com/livekit/livekit-server). Tokens are minted on a backend: [Authentication](https://docs.livekit.io/frontends/build/authentication.md). The server SDK that signs tokens is `io.livekit:livekit-server`: [server-sdk-kotlin](https://github.com/livekit/server-sdk-kotlin/blob/main/README.md). Ports and the note that 7880 sits behind TLS are in [Ports and firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/). Host networking for Docker is in [Deploying LiveKit](https://docs.livekit.io/transport/self-hosting/deployment/). Self-hosted token removal does not invalidate an already issued token: [Tokens and grants](https://docs.livekit.io/realtime/server/generating-tokens/).
