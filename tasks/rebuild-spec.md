# Vesper rebuild spec (2026-12-04)

This file is the contract between the backend and frontend work. It replaces the call parts of
`tasks/plan.md` and `tasks/todo.md` where they disagree. Domain terms stay as in `GLOSSARY.md`.

## Why the rebuild

Review findings on the first implementation:

1. Call presence is tied to the room WebSocket, not to LiveKit. A member reading the log keeps a
   call "live" forever; a member whose socket drops ends the call while still talking in LiveKit.
2. The browser LiveKit URL is hard-coded to `ws://127.0.0.1:7880` on both sides. No deploy works.
3. Every token request opens a blocking TCP probe (up to 300 ms) to LiveKit on a request thread.
4. All JDBC work runs on Pekko's default dispatcher, inside actors and routes (`blocking {}` does
   not move work off the thread). One synchronized connection serializes every read.
5. WebSocket: no `Origin` check (cross-site WebSocket hijacking), streamed frames are concatenated
   without a size limit (memory DoS), no command rate limit, no keep-alive, the session is never
   re-checked after upgrade.
6. No CSRF defense beyond `SameSite=Lax`; `Secure` cookie flag hard-coded off; no sign-in rate
   limit; JSON bodies accept the default 8 MB; no security headers on API responses.
7. No "my rooms" list: the home page cannot show the rooms an account belongs to.
8. Frontend: ~9k lines of hand-built DOM, no audio autoplay unlock, no device picker, no
   reconnect state, no active speaker, no connection quality.

## Configuration (environment)

| Variable | Default | Meaning |
| --- | --- | --- |
| `VESPER_BIND` | `127.0.0.1` | HTTP bind host |
| `VESPER_PORT` | `8080` | HTTP port |
| `VESPER_DB` | `vesper.sqlite` | SQLite path; files live in `files/` beside it |
| `VESPER_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma list of allowed browser origins (Origin check for WS and unsafe methods) |
| `VESPER_SECURE_COOKIE` | `false` | `true` behind TLS: cookie gets `Secure` and the `__Host-` prefix |
| `VESPER_TRUST_PROXY` | `false` | `true`: client IP for rate limits comes from the last `X-Forwarded-For` hop |
| `VESPER_WEB_DIR` | unset | If set, the server serves the built SPA from this folder (with `index.html` fallback) |
| `LIVEKIT_URL` | `ws://127.0.0.1:7880` | URL the **browser** uses to reach LiveKit (`wss://…` in production) |
| `LIVEKIT_API_URL` | derived from `LIVEKIT_URL` (`ws`→`http`) | URL the **server** uses for RoomService |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | unset | Unset: calls are refused with `503 unavailable`; the rest of the app works |

## Call lifecycle (server owns truth, LiveKit owns presence)

States on the room row stay `idle | ringing | voice | video`.

1. **Start** (`startCall` over the socket, or `POST /api/rooms/{id}/call` with `{"mode":"voice"|"video"}`):
   membership check, `idle → mode` claim, one `call_started` row committed, then the ring is pushed
   to every other member's open sockets. The starter gets a token right away (no accept step for the
   starter). A start while a call is up returns a token for the running call; no second row.
2. **Join** (`acceptRing` over the socket, or `POST /api/rooms/{id}/call/token`): membership check,
   then a token. Decline mints nothing and changes nothing.
3. **Presence** comes from LiveKit webhooks on `POST /api/livekit/webhook`, verified with the
   LiveKit `WebhookReceiver` (API key + secret, `Authorization` header JWT with body sha256).
   Unverified bodies get `401`. Events used: `participant_joined`, `participant_left`,
   `room_finished`. Identity is the account id; the room name is the Vesper room id. Unknown
   rooms and non-member identities are ignored (and logged).
4. **End**: one `call_ended` row and `idle` when the LiveKit room has no participants left
   (`participant_left` with zero remaining, or `room_finished`). Ring timeout: a call that nobody
   joins in LiveKit within 60 s is ended. Reconcile: every 30 s and at startup the server asks
   LiveKit `RoomService.listRooms` / `listParticipants` for rooms it thinks are live and ends the
   ones LiveKit does not have (covers lost webhooks and server restarts). If LiveKit is
   unreachable, reconcile does nothing (never end a call because LiveKit is down).
5. Live roster for the UI: the server pushes `{"type":"call","roomId","mode","participants":[accountId…]}`
   on each change to members viewing the room, and to rung members.

Token: identity = account id, name = display name, room = Vesper room id, grants roomJoin,
canPublish, canSubscribe, canPublishData; sources limited to microphone, camera, screen_share,
screen_share_audio. TTL 10 minutes (LiveKit refreshes it while connected). No `roomAdmin`,
no `roomCreate`, no `canUpdateOwnMetadata`.

## Wire contract changes

REST (all JSON, `application/json` required on bodies, bodies ≤ 64 KiB except uploads):

- `GET /api/rooms` → `{"rooms":[{"id","name","kind":"group"|"direct","creatorId","memberCount","callMode":"idle"|"ringing"|"voice"|"video","lastMessage":{"authorId","body","kind","createdAt"}|null,"peer":{"id","handle","displayName"}|null}]}` — only rooms the caller is a member of, newest activity first. (`peer` is the other member of a direct room.)
- `POST /api/rooms/{id}/call` `{"mode"}` → `200 {"url","token","mode","started":true|false}`
- `POST /api/rooms/{id}/call/token` → `200 {"url","token","mode"}`; `409 {"error":"idle"}` when no call is up.
- `GET /api/rooms/{id}` adds `"call":{"mode","participants":[accountId…]}`.
- Errors keep the shape `{"error":code,"message":text}`.

Socket `GET /ws` (session cookie + allowed `Origin`):

- Client → server: `join`, `leave`, `startCall{roomId,mode}`, `acceptRing{roomId}`, `declineRing{roomId}`,
  `ping`. Frames over 16 KiB close the socket (1009). More than 30 commands in 10 s closes it (1008).
- Server → client: `roster` (viewers, unchanged), `message`, `file`, `ring{roomId,mode,authorId}`,
  `call{roomId,mode,participants}`, `callEnded{roomId}`, `token{roomId,url,token,mode}`,
  `pong`, `error{error,message}`.
- The server re-checks the session every 60 s; a dead session closes the socket (4401).

## Frontend

React 19 + TypeScript + Vite + Tailwind CSS v4, `livekit-client` + `@livekit/components-react`.
Visual direction: "Night Glass" — the canvas at https://claude.ai/artifact/TNibsn5XmMfm1hfKiMCuwA,
copies of the artboards in `docs/design/*.dc.html` (Main = call room, Home, SignIn, Mobile).
Inter body, Space Grotesk headings, ink ground `#07080d`, glass panels `rgba(12,13,20,.78)`,
accent violet `#7c5cff`, end-call coral `#ff4d6d`, speaking mint `#34d399`, violet/crimson aurora
backdrop.

Call reliability on the client: `RoomAudioRenderer` + `StartAudio` (autoplay unlock), pre-join
device check with mic level meter, device pickers, `adaptiveStream` + `dynacast`, echo
cancellation / noise suppression / auto gain on, reconnecting banner, connection quality per tile,
active speaker ring, mic and camera never enabled without a click, screen share tile separate.
Markdown in messages is rendered to React elements (no `dangerouslySetInnerHTML`).
