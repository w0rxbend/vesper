# Chat stack

Record of the 2026-11-30 deep-research run `wf_01a22e5aab6c7d93b55320903430f4d9`. The text under the rule is the report, unchanged. Read [the index](README.md) before treating any recommendation as the build. This report's PostgreSQL log, Redis bus, and S3 files were not adopted. SQLite and the local file directory stayed. One SFU node per room, and write-then-push, still match [ADR 0006](../adr/0006-livekit-for-the-call.md).

---

# Research result

**Status: Partial**

A small team should keep the durable message log in one PostgreSQL database, push live text over a WebSocket only after that write, and run each group voice or video room on one SFU node. Redis is a replication bus and cache, not history, and a media server’s room chat is not a log. Member files belong in a private S3-compatible bucket, handed out with presigned URLs that expire and can constrain size and type. Split in-memory fan-out onto its own processes, and add SFU nodes only as new rooms, before replacing that database.

### Realtime text, the log, and fan-out

Worker processes can share one PostgreSQL database; SQLite is only for a demo. Redis pub/sub carries the replication stream between those processes and can be a shared cache. It is not the durable history. [S5]

As of the Koi Pond write-up updated 27 June 2023, a sent message is written to the messages table in Vitess before a realtime event goes to clients on their active WebSocket connections. [S3] As of 11 April 2023, that fan-out is stateful and in memory: a Channel Server sends the message to every subscribed Gateway Server, and each gateway, which holds the WebSocket subscriptions, pushes it to clients subscribed to that channel. Presence is a separate in-memory set, queried through the gateway, and only for users visible on screen. [S4]

Discord’s message log, in the 6 March 2023 account, has been ScyllaDB since the May 2022 cutover, from 177 Cassandra nodes to 72 ScyllaDB nodes, partitioned by channel and a time-window bucket. [S1] As of 25 October 2023, live fan-out is one in-process Elixir process per guild to per-client session processes, which forward updates over a WebSocket. Presence is work on that guild process, not a write to the message database, and relays split fan-out up to about 15,000 sessions. [S2]

Matrix is the transport outlier. Client-Server API v1.19, current as of 30 November 2026, makes JSON over HTTP mandatory and delivers new events by long-polling GET /sync, not by WebSocket, MQTT, or a message bus. [S6]

### Voice and video

For a self-hosted LiveKit deployment, peer-to-peer fits about two or three people, because beyond that each peer uploads a separate copy and few connections can consistently upload five 720p streams at 1.5 Mbps each. Larger groups need one SFU node per room that forwards encoded tracks without decoding or re-encoding, not an MCU that decodes, mixes or composites, and re-encodes one stream, drops per-track control, and is hard to split off one machine. Pion is the Go WebRTC library inside LiveKit server; the server is the SFU. [S7] LiveKit room chat is not a substitute log: only people in the room when a message is sent receive it, and history is not persisted between sessions. [S16]

Discord’s current DAVE protocol still treats the SFU as a transport hop. Codec handling covers OPUS, VP8, VP9, H.264, H.265, and AV1. OPUS and VP9 frames are fully encrypted; VP8, H.264, H.265, and AV1 keep defined unencrypted ranges. The SFU forwards RTP only after the packets decrypt with the expected transport key, and it never receives the decrypted end-to-end frame. Those unencrypted ranges are authenticated so the SFU cannot replace the media. [S8]

Janus VideoRoom, last updated 2026-09-23, is the same shape of SFU: an audio/video router where each peer publishes feeds others subscribe to, from a one-speaker webinar to a full mesh. The sample room defaults audio to Opus and video to VP8. [S9]

### Files and images

Amazon S3 objects are private by default; only the owner can access them. The owner can grant a time-limited download with a presigned URL signed by that owner’s credentials. [S10] A presigned URL can also authorize upload of one specific object without giving the uploader AWS credentials. It is a bearer token, works repeatedly until it expires, and a new upload to the same key replaces the existing object. [S11] A browser POST policy can set a minimum and maximum size, including the documented 1 to 10 MiB range, and can require Content-Type to match exactly or by prefix, such as image/. [S12]

Slack lets members and guests add files up to 1 GB, scans them for viruses and other malware, and does not upload a file if malware is detected. [S13] An image preview is inline only when the longest side is under 25,000 pixels and the image is under 45 million pixels total. Microsoft Office files larger than 50 MB are not previewed. [S14]

### Licenses and the first split

PostgreSQL is under the PostgreSQL License, similar to BSD or MIT: use, copy, modification, and distribution for any purpose without fee, with no plans to change that license. [S17] LiveKit server is Apache License 2.0, a perpetual, worldwide, non-exclusive, no-charge, royalty-free copyright license to reproduce and distribute the work. [S15] From Redis 8, Redis Open Source is a choice of RSALv2, SSPLv1, or AGPLv3. RSALv2 and SSPLv1 are not open source licenses. AGPLv3 is an OSI-approved open source license. [S18]

Start messages as one PostgreSQL-backed service and calls as one SFU node plus a private bucket. The first real split is extra fan-out processes on that same database, then more SFU nodes for more rooms. The Vitess table and the ScyllaDB message cluster are what those products ran only after fan-out was already its own tier.

## Sources
- [S1] "How Discord Stores Trillions of Messages" — "https://discord.com/blog/how-discord-stores-trillions-of-messages"
- [S2] "Maxjourney: Pushing Discord's Limits with a Million+ Online Users in a Single Server" — "https://discord.com/blog/maxjourney-pushing-discords-limits-with-a-million-plus-online-users-in-a-single-server"
- [S3] "Load Testing with Koi Pond" — "https://slack.engineering/load-testing-with-koi-pond/"
- [S4] "Real-time Messaging" — "https://slack.engineering/real-time-messaging/"
- [S5] "Scaling synapse via workers" — "https://element-hq.github.io/synapse/latest/workers.html"
- [S6] "Matrix Client-Server API v1.19" — "https://spec.matrix.org/v1.19/client-server-api/#syncing"
- [S7] "LiveKit SFU" — "https://docs.livekit.io/reference/internals/livekit-sfu/"
- [S8] "DAVE protocol.md" — "https://github.com/discord/dave-protocol/blob/main/protocol.md"
- [S9] "Janus VideoRoom plugin documentation" — "https://janus.conf.meetecho.com/docs/videoroom.html"
- [S10] "Sharing objects with presigned URLs" — "https://docs.aws.amazon.com/AmazonS3/latest/userguide/ShareObjectPreSignedURL.html"
- [S11] "Download and upload objects with presigned URLs" — "https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html"
- [S12] "POST Policy" — "https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sigv4-HTTPPOSTConstructPolicy.html"
- [S13] [S14] "Add files to Slack" — "https://slack.com/help/articles/201330736-Add-files-to-Slack"
- [S15] "livekit LICENSE" — "https://raw.githubusercontent.com/livekit/livekit/master/LICENSE"
- [S16] "Chat | React Components | LiveKit Documentation" — "https://docs.livekit.io/reference/components/react/component/chat.md"
- [S17] "PostgreSQL: License" — "https://www.postgresql.org/about/licence/"
- [S18] "Licenses | Redis" — "https://redis.io/legal/licenses/"

## Coverage and uncertainty
- "Question 1 uncertainty: No 2025-2026 Discord or Slack engineering post was found that confirms or replaces the May 2022 ScyllaDB cutover or the 2023 Elixir and Java realtime designs."
- "Question 1 uncertainty: Telegram's current MTProto page lists WebSocket and WebSocket-over-HTTPS among TCP, HTTP, HTTPS, and UDP, and says a session is not tied to one connection. It does not document the server-side durable log, presence store, or fan-out."
- "Question 1 uncertainty: MQTT and Kafka are not assigned realtime transport, the durable log, presence, or fan-out in the Discord, Slack, Synapse, Matrix spec, or Telegram pages inspected."
- "Question 1 uncertainty: Dendrite's FAQ says to use PostgreSQL above a couple of users and to back up both the database and the JetStream directory. The same FAQ still says Dendrite is not for hosts that demand uptime, and it was not checked against a newer README maintenance-mode statement."
- "Question 1 uncertainty: Redis's current Pub/Sub doc says delivery is at-most-once and a message is lost if the subscriber cannot handle it. That supports not using Redis pub/sub as the durable log, but it was not cross-checked against a Synapse version pin newer than the live workers page."
- "Question 1 uncertainty: Cassandra is Discord's previous message store in the 2023 post, not the store after the May 2022 cutover. No primary page read here assigns Cassandra, ScyllaDB, or Postgres to Slack, or Vitess to Discord or Matrix."
- "Question 2 uncertainty: No 2025–2026 Discord page inspected here describes a TURN server. The voice guide uses direct UDP, hole punching, and voice-server IP discovery. The 10 September 2018 post said native clients skip ICE because they connect to the media relay, while browsers use ICE, DTLS, and SRTP. That split was not restated in the 2026 pages."
- "Question 2 uncertainty: ion-sfu’s master README calls it an embeddable Go SFU and points batteries-included deploys at LiveKit. The calendar year of tag v1.11.0 was not verified, so this pass does not treat ion-sfu as a current full media server."
- "Question 2 uncertainty: Jitsi Videobridge’s master README calls it a WebRTC SFU in the Jitsi Meet stack. That README has no release version or date."
- "Question 2 uncertainty: Janus AudioBridge, same docs site and also dated 2026-09-23, mixes Opus and disables video. That plugin is not the VideoRoom SFU."
- "Question 2 uncertainty: Pion’s README as fetched still announces v4.0.0. A release-page snippet called v4.2.0 the last large release of 2025. That release body was not opened in full."
- "Question 2 uncertainty: Discord’s 5 March 2024 Go Live post said video was VP8 and H.264, with HEVC and AV1 encoders on specific platforms. DAVE’s current spec also documents VP9 and H.265. No later Discord post inspected here reconciles the two lists. Neither LiveKit nor the June 2026 Discord post gives a maximum user count at which one SFU must be split."
- "Question 3 uncertainty: No Slack or Discord page read here says that deleting an ordinary message always deletes the stored file. Slack says files are deleted individually. Only an Enterprise org option, Align file retention to message retention rules, keeps files until the messages that shared them are deleted, then permanently deletes them; unshared files get a 30-day grace period."
- "Question 3 uncertainty: Discord says ephemeral attachments are removed after a set period and are guaranteed only while the message exists. It does not say that deleting a normal message deletes the CDN object. A message edit keeps only attachments listed in the attachments array."
- "Question 3 uncertainty: S3 Content-Type rules constrain the declared header, not the bytes. Discord file-type filtering only checks the filename extension and does not inspect file contents."
- "Question 3 uncertainty: The S3 pages read do not document a built-in virus scan on upload. Discord's File Attachments FAQ documents NSFW image scanning that can block an upload, not antivirus. GuardDuty Malware Protection for S3 can scan new uploads, but it is optional GuardDuty behavior."
- "Question 3 uncertainty: Discord's API reference says attachment CDN URLs are signed and expire (ex, is, hm) and that the default per-file limit is 20 MiB, possibly higher with Nitro or a boost. The Help Center says 20MB for non-Nitro, 50MB for Nitro Basic, and up to 1GB for Nitro, and says some users are in size experiments. Those MB and MiB figures were not treated as the same cap."
- "Question 4 uncertainty: No primary page inspected names one 2026 service, or one compose of NATS or Redis, Postgres, LiveKit or mediasoup, and S3-compatible storage, that by itself provides durable text, presence, small-group calls, and private uploads."
- "Question 4 uncertainty: mediasoup's scalability page says it does not provide a signaling protocol, that one worker is one CPU core and can typically handle over about 500 consumers, and that the app should spread rooms across workers and then hosts. That was read, but it is an application-defined protocol, so it is not treated here as the no-new-protocol starter. Its ISC text is on a separate license page."
- "Question 4 uncertainty: NATS server's LICENSE file is Apache 2.0. The sizing guide says a node spends CPU, memory, disk, and file descriptors, and that disk is the resource a file-storage stream is most likely to exhaust. Those are two documents, and neither assigns NATS to presence versus Redis."
- "Question 4 uncertainty: The PostgreSQL licence page and the Redis legal page do not state a main operational cost such as disk or RAM."
- "Question 4 uncertainty: No S3-compatible license and deploy-cost pair was taken from a page that loaded. The Garage license URL returned HTTP 404, so private-upload license and cost are omitted."
- "Question 4 uncertainty: Nothing inspected says to split Postgres, NATS, or object storage before the LiveKit node. The only documented first split for growing rooms or concurrent calls is more LiveKit nodes, with Redis required only in that distributed mode, while one room stays on one node."
- "Claim claim-7 was excluded by verification: One SFU host for the whole call, the 2.7x Iceland ping, and etcd strain at 25,000 Cloudflare voice hosts are in the 9 June 2026 post. The post does not say Discord scales by adding hosts instead of splitting a call, and it names only Bucharest and Stockholm as moving to the Rust SFU in late 2025, not all media on that path.."
- "Claim claim-8 was excluded by verification: The guide says Opus at 48 kHz stereo “should” be used after an RTP header, not that it is required, and IP discovery only “can assist” or be done “if required.” It does not require hole punching plus IP discovery. Transport encryption to the SFU during E2EE and the 1 March 2026 E2EE-only line are on the page, but those matches do not make the whole claim exact.."
- "Claim claim-10 was excluded by verification: The overview does describe mediasoup as an SFU and lists group video chat as a use case, but it does not say that not mixing or transcoding is why an SFU beats a mixer or MCU on performance, throughput, and latency. That cause is attached only to using fewer resources.."
- "Claim claim-17 was excluded by verification: A versioning-enabled DeleteObject that omits versionId does insert a delete marker. The same page says permanent removal is not limited to buckets with versioning off: supplying versionId permanently deletes a version, and versioning-suspended deletes can remove the null version.."
- "Claim claim-18 was excluded by verification: The page does say a single node has no external dependencies, multi-node mode requires Redis, and each self-hosted room must fit on one node. It does not say the thing you add when rooms or concurrent calls outgrow one machine is a call process.."
- "Claim claim-19 was excluded by verification: The deployment guide says scalability is bound by CPU and bandwidth and recommends 10Gbps ethernet and compute-optimized instances. It does not call that the production cost, and it does not say there is no separate protocol service.."
