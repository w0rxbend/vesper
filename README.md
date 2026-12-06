# Vesper

Vesper is a small, self-hosted place for people who already know each other. Registered accounts first become contacts. Contacts can then share standing rooms of up to eight members. Each room keeps a written log with formatted text, images and files, and any member can start a live voice or video call inside it. The call runs on a self-hosted LiveKit server, while the Vesper server owns accounts, contacts, rooms, invites, the log and the decision of who may join a call.

The product terms (account, contact, room, member, invite, call, deletion request) are defined in [GLOSSARY.md](GLOSSARY.md). The build contract is [tasks/rebuild-spec.md](tasks/rebuild-spec.md), with the round 2 additions in [tasks/round2-spec.md](tasks/round2-spec.md). The design decisions are recorded in [docs/adr](docs/adr), and the server is described in [docs/pekko.md](docs/pekko.md).

| Desktop | Phone |
| --- | --- |
| ![Home page in the night-glass theme, with the room list sidebar, a live call banner, an invite with Accept and Decline, favorites, and contacts with presence](docs/screenshots/round2/home-night-glass-desktop.png) | ![Home page on a phone screen in the night-glass theme](docs/screenshots/round2/home-night-glass-phone.png) |
| ![A room log in the daylight theme, with the room list sidebar and a live call banner](docs/screenshots/round2/room-log-daylight-desktop.png) | ![The full-screen room list on a phone screen in the daylight theme, with filters and unread badges](docs/screenshots/round2/rooms-daylight-phone.png) |
| ![Settings, Appearance section, in the midnight theme](docs/screenshots/round2/settings-appearance-midnight-desktop.png) | ![Settings, Appearance section, on a phone screen in the midnight theme](docs/screenshots/round2/settings-appearance-midnight-phone.png) |
| ![The quick switcher, opened with Ctrl+K, over rooms, favorites and contacts](docs/screenshots/round2/switcher-night-glass-desktop.png) | ![Settings, My profile section, with picture upload, display name and status text](docs/screenshots/round2/settings-profile-night-glass-desktop.png) |

The screenshots were taken against canned demo data, not a live server. All 23 round 2 screenshots, covering three themes at 1440x900 and 390x844, are in [docs/screenshots/round2](docs/screenshots/round2). The phone room-log screenshots there predate the compact phone room header. The round 1 screenshots, including a live video call, are in [docs/screenshots](docs/screenshots).

## Features

1. **Contacts and rooms.** Accounts find each other by handle or display name and become contacts. Contacts share a direct room, or join group rooms of up to eight members by invite. An invited account sees who invited it to which room and can accept or decline.
2. **Room log.** Each room keeps a log with formatted text, images and files. The log is virtualized, so a room with thousands of messages scrolls smoothly. A "new messages" divider marks where you stopped reading, and "Jump to latest" brings you back. Read markers are stored on the server, so unread counts follow you across tabs and devices.
3. **Calls.** Any member can start a voice or video call in a room. Calls run on LiveKit and support screen share, device switching during a call, and automatic reconnects after a network drop.
4. **Room list.** A sidebar on desktop and a full-screen list on phones, with fuzzy search, filters (All, Unread, Direct, Groups, Live), sorting by activity or name, pinned rooms you can reorder, unread badges, a live-call indicator, presence and a message preview. Ctrl+K (Cmd+K on macOS) opens a quick switcher. Alt+Up and Alt+Down move between rooms, and Alt+Shift+Up and Alt+Shift+Down move between unread rooms.
5. **Favorites and presence.** Starred accounts appear in a strip on Home and People, with presence, status text, and one-click buttons to open the direct room or start a voice call. Contacts see each other as online, idle, do not disturb or offline. An account can appear invisible or hide its status.
6. **Settings.** A full-page settings screen with My profile (avatar with square crop, display name, status, status text, accent color), Appearance, Notifications, Voice & video, Privacy & data, and sign-out. Settings apply at once and are saved on the server, so they follow the account to other browsers.
7. **Themes.** Three themes: night-glass (the default), midnight (solid surfaces, no blur, higher contrast) and daylight (light). Density, font size, reduced motion, message layout and avatars can be adjusted.
8. **Offline and fast starts.** The client keeps a cache per account in IndexedDB. It paints from the cache first, syncs only what changed, and works offline for reading. Messages written offline wait in an outbox and are sent exactly once when the network returns. All tabs of a browser share one socket. [ADR 0008](docs/adr/0008-local-first-client-cache.md) explains the design and its data-at-rest rule.
9. **Installable app.** The production build is a progressive web app with a manifest, icons and a service worker that keeps the app shell available offline. A prompt offers new versions.
10. **Notifications.** While no tab is visible, the leader tab shows desktop notifications for rings and messages, as the notification settings allow. Permission is asked only from a button. The unread total appears in the page title and on the app badge.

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

1. **Browser.** The web app in `web/` is a React 19 and TypeScript single-page app built with Vite and Tailwind CSS v4. It talks to the Vesper server over REST and one WebSocket per browser, which the tabs share through an elected leader tab. It keeps a local cache per account in IndexedDB. For a call, it receives a short-lived join token from the Vesper server and then connects to LiveKit directly. Media never passes through the Vesper server.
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
| Server unit and integration tests | `./mill --ticker false server.test` | Uses MUnit. Starts in-process servers and a fake LiveKit, so no Docker is needed. Compiles with `-Werror`. |
| Server compile only | `./mill server.compile` | |
| Web type check | `cd web && npm run check` | Runs `tsc --noEmit` over `src/` and `e2e/`. |
| Web unit tests | `cd web && npm test` | Runs Vitest: API and socket checks, room sync, outbox, socket hub, settings, theme contrast, notifications, the room list, the log model and more. |
| Web production build | `cd web && npm run build` | Writes `web/dist`, including the service worker. The main chunk must stay under 150 kB gzip. Source maps are not emitted. |
| End-to-end tests against the dev server | `cd web && VESPER_E2E_DB=<server database> npm run e2e` | Playwright project `dev`: every spec except the offline one. |
| End-to-end offline test against a production build | `cd web && npm run e2e:offline` | Playwright project `preview`: `offline.spec.ts`. |

The end-to-end specs in `web/e2e/` are:

| Spec | Proves |
| --- | --- |
| `call.spec.ts` | Two members talk in a voice call, then video, then both leave, with one `call_started` and one `call_ended` row. An account outside the room cannot get a call token. |
| `call-media.spec.ts` | Screen share reaches the other member as its own tile, switching the microphone mid-call keeps audio flowing, and a five-second network drop reconnects the call without ending it. |
| `rooms.spec.ts` | An invited contact sees who invited them to which room and can decline. Reading a room in one tab clears its unread badge in another tab and after a reload. |
| `profile.spec.ts` | Appearance chosen in one browser is applied in another browser of the same account. A favorite shows live presence: online, offline after the last page closes, and offline while invisible. |
| `large-log.spec.ts` | A room with 5,000 messages stays virtualized and scrolls to its start without long tasks. |
| `offline.spec.ts` | The app starts offline from the cache, and a message written offline is delivered exactly once when the network returns. |

The end-to-end tests do not start anything by themselves. To run them:

1. Start LiveKit: `docker compose up -d livekit`.
2. Start the server with the `.env.example` values and a fresh database, for example `VESPER_DB=/tmp/vesper-e2e/vesper.sqlite ./mill server.run`. It must listen on port 8080.
3. For `npm run e2e`, start the dev server on port 5173 with `cd web && npm run dev`, then run `VESPER_E2E_DB=/tmp/vesper-e2e/vesper.sqlite npm run e2e`. `large-log.spec.ts` writes its 5,000 messages straight into that database file, because the posting rate limit would make 5,000 posts take more than an hour.
4. For `npm run e2e:offline`, stop the dev server, build the app, and serve the build on port 5173 instead, because only a production build registers the service worker: `npm run build && node_modules/.bin/vite preview --port 5173 --strictPort`. Then run `npm run e2e:offline`.

`e2e/global-setup.ts` creates two shared accounts once per database and saves their sessions in `web/e2e/.auth/` (ignored by git), so the specs do not spend the sign-in limit. The server allows five registrations per client address per hour: the two shared accounts and the three accounts of `call.spec.ts` use all five. A second full run within the hour therefore needs a fresh `VESPER_DB`, and running the suite more than about twice in 15 minutes needs a server restart because of the sign-in limit (10 password checks per address per 15 minutes). The suite expects the Chromium build that matches the pinned `@playwright/test` version; run `node_modules/.bin/playwright install chromium` if it is missing.

A read-path load script lives in `server/load/read-load.mjs`.

## Configuration

The server reads these environment variables when it starts. `.env.example` lists them with comments.

| Variable | Default | Meaning |
| --- | --- | --- |
| `VESPER_BIND` | `127.0.0.1` | Host address the HTTP server binds to. |
| `VESPER_PORT` | `8080` | HTTP port. |
| `VESPER_DB` | `vesper.sqlite` | Path of the SQLite database. With disk storage, uploaded files are stored in a `files/` directory next to it. |
| `VESPER_STORAGE` | `disk` | `disk` or `s3`. With `s3`, startup checks that the bucket is reachable and writable. OCI steps are in [docs/deploy-oci.md](docs/deploy-oci.md). That page records that a live OCI check was not run. |
| `VESPER_S3_ENDPOINT` | required when storage is `s3` | S3 API endpoint. Unset `s3` settings refuse startup by variable name and do not call the endpoint. |
| `VESPER_S3_REGION` | required when storage is `s3` | Region sent on each storage request. |
| `VESPER_S3_BUCKET` | required when storage is `s3` | Bucket name. |
| `VESPER_S3_ACCESS_KEY` | required when storage is `s3` | Storage access key. Never logged and never sent to the browser. |
| `VESPER_S3_SECRET_KEY` | required when storage is `s3` | Storage secret key. Never logged and never sent to the browser. |
| `VESPER_S3_PATH_STYLE` | required when storage is `s3` | `true` or `false`. Path-style access puts the bucket in the URL path. |
| `VESPER_UPLOAD_MODE` | `proxy` | `proxy` sends upload parts through this server. `direct` gives the browser a presigned PUT. `direct` requires `s3`. |
| `VESPER_MAX_FILE_BYTES` | `0` | Largest file a session may declare, in bytes. `0` means no cap beyond storage. |
| `VESPER_ACCOUNT_QUOTA_BYTES` | `0` | Bytes one account may have in attached files plus open upload sessions. `0` means no account cap. |
| `VESPER_UPLOAD_BUDGET_BYTES` | 10 GiB | Bytes one account may upload per day. A session is charged its full declared size when it opens, so this default fits one 10 GiB file. `0` means no daily cap. |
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
| `docs/review-2026-12.md` | The review of the first implementation, the rebuild, and round 2. |
| `docs/pekko.md` | How the server works: actors, thread pools, socket frames and the call lifecycle. |
| `docs/screenshots/` | Screenshots of round 1, and of round 2 in `round2/`. |
| `tasks/` | The rebuild spec, the round 2 spec, the original plan and the task list. |
| `docker-compose.yml`, `livekit.yaml` | The local LiveKit server and its development configuration. |
