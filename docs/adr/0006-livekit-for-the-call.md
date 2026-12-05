# LiveKit carries the call

Accepted, and amended by ADR 0007. ADR 0007 moves call presence from the room socket to LiveKit webhooks and a periodic reconcile, and it lets the Vesper server call LiveKit's RoomService. This record supersedes the forwarder in ADR 0001 and the mediasoup child that the first draft of ADR 0005 described. ADR 0002, ADR 0003 and ADR 0004 stay. SQLite, markdown and the local file directory stay. Updated on 2026-12-05 to match the server as built.

## Decision

The call uses the official LiveKit server. That server is a Go binary. We do not fork it, and we do not carry its media signaling on our socket. A member joins with the LiveKit client SDK and a short-lived token. Our WebSocket carries the log, the roster, the ring and the call state. It does not carry produce, consume or DTLS.

The Vesper server owns accounts, contacts, rooms, invites, the log, the session, and the decision that this account may enter this call. Its LiveKit work is limited to three things:

1. **Join tokens.** After the session and membership checks, it signs a join token with `io.livekit:livekit-server`. The token identity is the account id, the name is the display name, and the LiveKit room name is the Vesper room id. The grants are room join, publish, subscribe and publish data. Publishing is limited to the microphone, camera, screen share and screen share audio. The token lives ten minutes, and LiveKit refreshes it while the client stays connected. It never grants room admin, room create or metadata updates. A non-member never receives a token.
2. **Webhooks.** It receives LiveKit's signed webhooks at `POST /api/livekit/webhook` and uses them to track who is in each call (ADR 0007).
3. **RoomService queries.** It asks RoomService (`listRooms` and `listParticipants`) which participants a room has: once at startup, every 30 seconds, and before a ring timeout ends a call. These calls never create or delete LiveKit rooms. LiveKit creates a room when the first participant connects.

The API secret stays in the Vesper process. The browser takes the token and talks to LiveKit directly. The Vesper server never sees the media bytes. Leaving a room view or losing the room socket does not end a call; only LiveKit's view of the room does (ADR 0007).

## Self-hosting

Self-hosting is one `livekit/livekit-server` process on a machine we control, with a public IP. `docker-compose.yml` runs the image pinned by version and digest, with host networking, which is the setup the LiveKit deploy guide recommends. UDP 50000 to 60000 carries the media. TCP 7881 is for clients that cannot use UDP. TCP 7880 sits behind TLS on 443, because the browser needs `wss://` for the signaling connection. The media does not go through that proxy.

One API key and secret live in `livekit.yaml`. The same secret signs the tokens and verifies the webhooks, and `webhook.urls` points at the Vesper server. Redis stays off until a second LiveKit node, and one room stays on one node. There is no egress, no SIP, no agent dispatch and no TURN block. Recording stays off.

## Evidence

The end-to-end tests in `web/e2e/` run two real browsers against the real Vesper server and a real LiveKit server, with Chromium's fake microphone and camera:

1. `call.spec.ts` proves that remote audio flows both ways, that mute and the camera work, that exactly one `call_started` and one `call_ended` row are written, and that a non-member cannot get a token.
2. `call-media.spec.ts` proves that a shared screen reaches the other member as its own tile and goes away when sharing stops, that switching the microphone mid-call keeps audio flowing, and that a five-second network drop in the browser reconnects the call without ending it.

Speech quality has not been scored by ear, a real desktop picker was not used for screen share, and the network drop is simulated inside the browser rather than on a real network interface.
