# LiveKit webhooks own call presence

Accepted on 2026-12-04. This amends ADR 0006. It replaces the part of the first implementation that took call presence from the room WebSocket, and it replaces ADR 0006's statement that the Vesper server does not call LiveKit's RoomService. Everything else in ADR 0006 stays: LiveKit carries the media, the Vesper server signs join tokens only for members, the token identity is the account id, and the LiveKit room name is the Vesper room id.

## Context

The first implementation decided who was in a call by looking at who had the room open over the Vesper WebSocket. That is the wrong source of truth, because the socket and the media connection fail independently. A member who only read the log kept a call "live" forever, even when nobody was talking. A member whose room socket dropped, for example after a network change or a closed tab, ended the call while they were still connected to LiveKit and talking. The server also had no way to notice that LiveKit had lost a room, and it could not recover its view after a restart.

LiveKit already knows exactly who is connected to each room. It reports joins and leaves through signed webhooks, and it answers questions about rooms and participants through its RoomService API.

## Decision

LiveKit decides who is in a call, and the Vesper server decides whether a call exists.

1. The Vesper server still owns the call's existence. Starting a call claims the room with a single `idle` to `voice` or `video` update and commits one `call_started` row. The id of that row is the call id, stored on the room.
2. Presence comes only from LiveKit. The server accepts `POST /api/livekit/webhook`, verifies the signature with LiveKit's `WebhookReceiver` using the API key and secret, and answers `401` to anything it cannot verify. It uses `participant_joined`, `participant_left` and `room_finished`. Identities that are not account ids, unknown rooms and non-members are ignored and logged.
3. A call ends when LiveKit says the room is empty: the last participant leaves, or LiveKit finishes a room that someone had joined. The end runs `UPDATE rooms SET call_mode='idle', call_id=NULL WHERE id=? AND call_id=?`, so each call gets exactly one `call_ended` row, even when webhooks arrive twice or out of order.
4. A call that nobody joins in LiveKit within 60 seconds is ended (the ring timeout). Before ending it, the server asks LiveKit whether the member is in the room after all, in case the join webhook was lost.
5. Every 30 seconds, and once at startup, the server asks LiveKit's RoomService about every call it believes is live and ends the ones that LiveKit no longer has. This covers lost webhooks and server restarts.
6. An unreachable LiveKit never ends a call during reconcile. A call that someone joined is never ended because LiveKit could not be asked.
7. The room socket no longer affects presence. Leaving a room view, or losing the socket, does not end a call. The socket only carries the resulting `call` and `callEnded` frames, which name the call id so a late end of an old call cannot clear a newer call in the same room.

The actor that joins these two sources is `server/src/com/worxbend/vesper/call/CallPresence.scala`. It never runs JDBC or network calls itself; database work and RoomService calls run as futures on their own thread pools and report back as messages.

## Alternatives considered

1. **Keep socket presence and add heartbeats.** Heartbeats would shorten the time a reader keeps a call alive, but they still measure the wrong connection. A member whose socket drops would still end a call they are speaking in.
2. **Poll RoomService only, without webhooks.** This is simpler, but every presence change would wait for the next poll, and the ring and roster in the UI would lag by up to the poll interval. Webhooks give immediate updates, and the poll stays as a safety net.
3. **Let the browser report joins and leaves.** The browser cannot be trusted to report its own presence, and it stops reporting exactly when it crashes or loses the network.

## Consequences

1. LiveKit must be able to reach the Vesper server's webhook URL, and `livekit.yaml` must sign webhooks with the same key the server uses. If webhooks are misconfigured and the server also cannot reach RoomService, a call that nobody was seen joining is ended after the 60-second ring timeout.
2. The Vesper server now depends on LiveKit's RoomService API with short timeouts on a separate thread pool, not only on the token-signing library.
3. Presence survives restarts of the Vesper server, because the startup reconcile rebuilds it from LiveKit.
4. Tests use a fake LiveKit (`server/test/src/com/worxbend/vesper/call/FakeLiveKit.scala`) that speaks RoomService and signs webhooks. The end-to-end test in `web/e2e/call.spec.ts` checks the real webhook path against a real LiveKit server.
