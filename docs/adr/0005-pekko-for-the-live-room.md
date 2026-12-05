# Pekko runs the live room

Accepted. This record was first written as a proposal next to `tasks/plan.md`. It was rewritten on 2026-12-05 to describe the server as it is built after the rebuild (`tasks/rebuild-spec.md`) and round 2 (`tasks/round2-spec.md`). The call itself is decided in ADR 0006, as amended by ADR 0007. ADR 0002, ADR 0003 and ADR 0004 are unchanged. The current behavior is described in `docs/pekko.md`.

## Context

Vesper is a small self-hosted app for people who already know each other. A room has at most eight members, and the browser is the only client. The server must do four things:

1. Keep the durable record: accounts, sessions, contacts, bookmarks, rooms, memberships, invites, messages, files, read markers, profiles and settings.
2. Push live changes to open browser sockets: new and deleted messages, rosters, rings, call state, read markers, invites, settings changes and presence.
3. Decide who may join a call, and keep track of which calls exist.
4. Stay simple to run on one machine, with one process and one data file.

## Decision

1. **One JVM process.** The Vesper server is one Scala 3 process on Apache Pekko 2.0. Pekko HTTP serves the REST API, the room WebSocket at `/ws`, the LiveKit webhook, and, when `VESPER_WEB_DIR` is set, the built web app. Pekko typed actors hold the live, in-memory state. The process owns identity (accounts, handles, sessions), contacts and bookmarks, rooms, memberships and invites, the message log and files, read markers, profiles, avatars and settings, account presence, the socket, and the call state stored on each room.
2. **SQLite is the record.** One SQLite file in WAL mode holds every durable row. The server keeps one writer connection, which serializes all writes, and six read-only connections, which run reads in parallel. Every JDBC call runs on the bounded `vesper.database-dispatcher` pool (12 threads), never on Pekko's default dispatcher. Schema changes are additive migrations. A command commits its row first and only then tells the socket layer, so a failed commit pushes nothing. Pekko Persistence is not used.
3. **Actors hold only live state, and they never block.** There are three kinds of actor:
   - one `RoomHub`, which knows every open socket per account, which sockets view which room, which accounts may appear in rosters, and the latest call snapshot per live room;
   - one `ConnectionActor` per open WebSocket, which parses client commands and is the only path that writes to that socket;
   - one `CallPresence`, which joins the database's view of which calls exist with LiveKit's view of who is in them.

   There is no actor per room, per message or per account at rest. Database work and LiveKit calls run as futures on their own pools, and their results come back to the actor as messages.
4. **LiveKit carries the media.** The official LiveKit server carries audio, video and screen share (ADR 0006). The Vesper server signs join tokens for members, receives LiveKit's signed webhooks, and asks LiveKit's RoomService which participants are in a room (ADR 0007). RoomService calls run on a separate two-thread `vesper.livekit-dispatcher` pool with short timeouts, so a slow LiveKit never starves the database pool. The Vesper server never sees media bytes.
5. **One node.** Pekko Cluster, Artery remoting and cluster sharding stay off. One process is the only writer of the SQLite file.

## Alternatives considered

1. **One actor per room.** The first proposal had a room actor per live room. One hub actor replaced it. Rooms are small, the hub renders each frame once and sends the same string to every recipient, and one actor makes ordering and the per-account socket cap simple. Round 2 added frames that go to accounts rather than rooms (read markers, invites, settings, presence), which also fit one hub better than many room actors.
2. **Pekko Persistence or event sourcing.** This would make the actor system a second database. SQLite already gives transactions, unique constraints for idempotent posts, and plain queries for the room list and unread counts. Rejected.
3. **PostgreSQL.** It allows many writers, but it adds a service to run and back up. One writer on one file is enough for this size. Moving to PostgreSQL is asked for first and gets its own record.
4. **Pekko Cluster.** It brings split-brain handling, sharding and serializer rollouts. None of that is needed while one machine holds every room. Rejected for now.

## Consequences

1. Live state lives in memory and is lost on restart: open sockets, rosters, account presence, rate-limit buckets and the call roster. Clients reconnect and re-read what they need. The call roster is rebuilt from LiveKit at startup by the reconcile in ADR 0007.
2. Writes are serialized on one connection. Long read transactions can delay the truncating WAL checkpoint, which runs in the one-minute housekeeping job.
3. A second server process must not open the same SQLite file. Running more than one node needs a new record.
4. Ordering of messages, delta sync cursors and read markers depends on SQLite rowids. A one-row `message_sequence` table makes sure a deleted rowid is never handed out again. Running `VACUUM` by hand could renumber rowids and must be avoided.
