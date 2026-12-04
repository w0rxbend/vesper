# Vesper

Vesper is a small, self-hosted place for people who already know each other. Registered accounts first become contacts. Contacts can then share standing rooms of up to eight members. Each room keeps a written log with formatted text, images and files, and any member can start a live voice or video call inside it. The call runs on a self-hosted LiveKit server, while the Vesper server owns accounts, contacts, rooms, invites, the log and the decision of who may join a call.

The product terms (account, contact, room, member, invite, call, deletion request) are defined in [GLOSSARY.md](GLOSSARY.md). The current build contract is [tasks/rebuild-spec.md](tasks/rebuild-spec.md), and the design decisions are recorded in [docs/adr](docs/adr).

| Desktop | Phone |
| --- | --- |
| ![Sign-in page on a desktop screen](docs/screenshots/signin-1440x900.png) | ![Sign-in page on a phone screen](docs/screenshots/signin-390x844.png) |
| ![Home page with the room list](docs/screenshots/home-1440x900.png) | ![Home page on a phone screen](docs/screenshots/home-390x844.png) |
| ![A room with a live two-person video call](docs/screenshots/room-call-1440x900.png) | ![A room with a live call on a phone screen](docs/screenshots/room-call-390x844.png) |

## Architecture

```
 +----------------------+      HTTPS: REST /api/...        +--------------------------+
 |       Browser        | -------------------------------> |      Vesper server       |
 |  React 19 web app    |      WSS: /ws (log, roster,      |  Scala 3 + Pekko 2.0     |
 |  livekit-client      | <------------------------------> |  one JVM process         |
 +----------------------+      ring, call, token frames)   +--------------------------+
            |                                                |        |            ^
            | WSS signalling                                 | JDBC   | RoomService| signed webhooks:
            | (7880, behind TLS on 443)                      v        | (HTTP)     | participant_joined,
            |                                     +----------------+  |            | participant_left,
            | WebRTC media                        |  SQLite (WAL)  |  |            | room_finished
            | (UDP 50000-60000 or TCP 7881)       |  and files/    |  |            |
            v                                     +----------------+  |            |
 +----------------------+                                             |            |
 |    LiveKit server    | <-------------------------------------------+            |
 |    (SFU in Docker)   | ---------------------------------------------------------+
 +----------------------+
```

The parts and their responsibilities are as follows.

1. **Browser.** The web app in `web/` is a React 19 and TypeScript single-page app built with Vite and Tailwind CSS v4. It talks to the Vesper server over REST and one WebSocket per tab. For a call, it receives a short-lived join token from the Vesper server and then connects to LiveKit directly. Media never passes through the Vesper server.
2. **Vesper server.** The server in `server/` is one Scala 3 process on Apache Pekko 2.0. It owns accounts, sessions, contacts, rooms, invites, the message log, attachments and the call state stored on each room. It signs LiveKit join tokens only for members of the room. All database work runs on a bounded database dispatcher, never on the Pekko default dispatcher.
3. **SQLite.** One SQLite file in WAL mode holds every durable row. The server keeps one writer connection and a small pool of read-only connections. Uploaded files are stored under generated ids in a `files/` directory next to the database file.
4. **LiveKit.** The official `livekit/livekit-server` binary carries the audio and video. LiveKit sends signed webhooks to the Vesper server when participants join or leave, and the Vesper server uses LiveKit's RoomService API to reconcile its view every 30 seconds and at startup. [ADR 0007](docs/adr/0007-livekit-webhooks-own-presence.md) explains why LiveKit, and not the room socket, decides who is in a call.

## Quick start

You need JDK 17 or newer (the project is tested on JDK 25), Node.js with npm, and Docker. All commands run from the repository root unless a step says otherwise.

1. Start LiveKit. The compose file runs the pinned LiveKit image with host networking and the development configuration in `livekit.yaml`:

   ```sh
   docker compose up -d livekit
   ```

2. Create your environment file and load it into the shell. The server reads its settings only from environment variables; it does not read `.env` by itself.

   ```sh
   cp .env.example .env
   set -a; . ./.env; set +a
   ```

3. Start the Vesper server in the same shell. It listens on `http://127.0.0.1:8080` and creates `vesper.sqlite` on first start.

   ```sh
   ./mill server.run
   ```

4. In a second terminal, start the web app. Vite serves it on `http://localhost:5173` and proxies `/api` and `/ws` to the server on port 8080.

   ```sh
   cd web
   npm install
   npm run dev
   ```

5. Open `http://localhost:5173`, create two accounts (for example in a normal window and a private window), make them contacts on the People page, open their direct room and start a call.

If `LIVEKIT_API_KEY` or `LIVEKIT_API_SECRET` is unset, the server logs a warning and answers every call request with `503 unavailable`. Accounts, rooms and the log still work.

## Tests

| What | Command | Notes |
| --- | --- | --- |
| Server unit and integration tests | `./mill server.test` | Uses munit. Starts in-process servers and a fake LiveKit, so no Docker is needed. Compiles with `-Werror`. |
| Server compile only | `./mill server.compile` | |
| Web type check | `cd web && npm run check` | Runs `tsc --noEmit`. |
| Web unit tests | `cd web && npm test` | Runs Vitest over the API checks, socket, ring reducer, call state and markdown renderer. |
| Web production build | `cd web && npm run build` | Writes `web/dist`. Source maps are not emitted. |
| End-to-end call test | `cd web && npm run e2e` | Playwright with two Chromium contexts and fake media devices. |

The end-to-end test does not start anything by itself. Before running it, start LiveKit with `docker compose up -d livekit`, start the server with the `.env.example` values and a fresh `VESPER_DB`, and start `npm run dev` in `web/`. The server allows five registrations per client address per hour and the suite registers three accounts, so a second run within the hour needs another fresh `VESPER_DB`. The suite expects the Chromium build that matches the pinned `@playwright/test` version; run `npx playwright install chromium` if it is missing.

A read-path load script lives in `server/load/read-load.mjs`.

## Configuration

The server reads these environment variables when it starts. `.env.example` lists them with comments.

| Variable | Default | Meaning |
| --- | --- | --- |
| `VESPER_BIND` | `127.0.0.1` | Host address the HTTP server binds to. |
| `VESPER_PORT` | `8080` | HTTP port. |
| `VESPER_DB` | `vesper.sqlite` | Path of the SQLite database. Uploaded files are stored in a `files/` directory next to it. |
| `VESPER_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated browser origins that may open the socket and send state-changing requests. Include the origin that serves the web app. |
| `VESPER_SECURE_COOKIE` | `false` | Set to `true` when the site is served over HTTPS. The session cookie then becomes `__Host-vesper_session` with `Secure`, HSTS is sent, and the server refuses to start with the development LiveKit secret or any secret shorter than 32 characters. |
| `VESPER_TRUST_PROXY` | `false` | Set to `true` only behind a reverse proxy you control. Rate limits then use the last `X-Forwarded-For` hop as the client address. |
| `VESPER_WEB_DIR` | unset | When set, the server serves the built web app from this directory, with an `index.html` fallback for client routes. |
| `LIVEKIT_URL` | `ws://127.0.0.1:7880` | The URL the browser uses to reach LiveKit. Use `wss://...` in production. It is also added to the page's `connect-src` policy. |
| `LIVEKIT_API_URL` | Derived from `LIVEKIT_URL` (`ws` becomes `http`, `wss` becomes `https`) | The URL the server uses for LiveKit RoomService calls. |
| `LIVEKIT_API_KEY` | unset | LiveKit API key. It must match a key in `livekit.yaml`. When the key or secret is unset, call requests answer `503`. |
| `LIVEKIT_API_SECRET` | unset | LiveKit API secret. It signs join tokens and verifies webhooks. |
| `JAVA_TOOL_OPTIONS` | unset | JVM options. Without a heap limit the JVM may take a quarter of the host's memory, so set `-Xmx512m`, or `-XX:MaxRAMPercentage=50` in a container. |

Two more variables affect only the Vite dev and preview servers in `web/`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `VESPER_API_ORIGIN` | `http://127.0.0.1:8080` | Where the dev and preview proxies send `/api` and `/ws`. |
| `VESPER_LIVEKIT_ORIGINS` | The local LiveKit origins on port 7880 | Space-separated LiveKit origins added to `connect-src` in the dev and preview security headers. |

Fixed server limits, such as request timeouts, body limits and the database dispatcher size, live in `server/resources/application.conf`.

## Production notes

The development setup binds everything to `127.0.0.1` and uses public development secrets. A real deployment needs the following changes.

1. **TLS in front of both services.** Browsers need `https://` for camera and microphone access and `wss://` for LiveKit signalling. Put a reverse proxy (for example Caddy or nginx) on port 443. Route the web app, `/api` and `/ws` to the Vesper server on port 8080, and make sure the proxy forwards WebSocket upgrades on `/ws`. Route a separate host name, for example `livekit.example.com`, from 443 to LiveKit on port 7880, also with WebSocket upgrades. Set `LIVEKIT_URL=wss://livekit.example.com`.
2. **Open the media ports.** WebRTC media does not go through the TLS proxy. Open UDP 50000 to 60000 and TCP 7881 on the LiveKit host. In `livekit.yaml`, remove the `127.0.0.1` bind address and `node_ip`, and set `rtc.use_external_ip: true` (or set `node_ip` to the public address) so LiveKit advertises an address that browsers can reach.
3. **Replace the LiveKit key and secret.** Generate a new API key and a random secret of at least 32 characters, put them in `livekit.yaml`, and set the same values in `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET`. Point `webhook.urls` in `livekit.yaml` at the Vesper server's `/api/livekit/webhook`. The webhook `api_key` must be the same key, because LiveKit signs each webhook with that key's secret.
4. **Set the security variables.** Set `VESPER_SECURE_COOKIE=true`, set `VESPER_ORIGINS` to the public origin of the site (for example `https://vesper.example.com`), and set `VESPER_TRUST_PROXY=true` only if the proxy sets `X-Forwarded-For` and clients cannot reach port 8080 directly.
5. **Serve the built web app from the server.** Run `npm run build` in `web/` and set `VESPER_WEB_DIR` to the resulting `web/dist`. The server then serves the app with its own content security policy, caches `/assets/*` as immutable, and falls back to `index.html` for client routes.
6. **Run the server as a jar.** `./mill show server.assembly` builds a single jar under `out/server/assembly.dest/out.jar`. Run it with `java -jar` and the environment variables above, including a heap limit in `JAVA_TOOL_OPTIONS`.
7. **Limit connections at the proxy.** The server caps sockets per account and rate-limits sign-in, registration, posts, uploads and search, but it does not limit connections per client address. Configure per-address connection limits in the proxy.
8. **Back up the data.** Back up the SQLite file and the `files/` directory together. Use SQLite's online backup (for example `sqlite3 vesper.sqlite ".backup backup.sqlite"`) rather than copying a live WAL database.
9. **Keep the LiveKit image pinned.** `docker-compose.yml` pins the LiveKit version and digest the server was tested with. Upgrade both together and rerun the end-to-end test.

## Repository layout

| Path | Contents |
| --- | --- |
| `server/` | The Vesper server: sources in `src/`, tests in `test/src/`, configuration in `resources/`, load script in `load/`. |
| `web/` | The web app: sources in `src/`, end-to-end tests in `e2e/`. |
| `docs/adr/` | Architecture decision records. |
| `docs/design/` | The "Night Glass" design artboards for the call room, home, sign-in and mobile screens. |
| `docs/review-2026-12.md` | The review of the first implementation and what the rebuild changed. |
| `tasks/` | The rebuild spec, the original plan and the task list. |
| `docker-compose.yml`, `livekit.yaml` | The local LiveKit server and its development configuration. |
