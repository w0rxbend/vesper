# Research records

These three files are the deep-research reports from 2026-11-30 and 2026-12-01. Each report says Status: Partial. The body under the rule is copied as written. It is a record. It is not the build.

The build is [ADR 0006](../adr/0006-livekit-for-the-call.md), [docs/pekko.md](../pekko.md), and [tasks/plan.md](../../tasks/plan.md). Where a report disagrees with those, those win.

The reports recommended three shapes this repo did not take.

1. PostgreSQL as the log, Redis as the fan-out bus, and an S3-compatible bucket for files. The log stays SQLite. Files stay in the local directory in ADR 0003. Redis stays off until a second LiveKit node.
2. Pekko Cluster when live room state must move between machines. The Scala process stays one machine. No Cluster, no Pekko Persistence, and no Artery.
3. One Rust process with mediasoup in-process, plus a Kubernetes operator for those workers. The call is the upstream `livekit/livekit-server` Go process. Pekko only signs the join token. There is no Rust process and no operator.

Four findings still match the build.

1. Commit the row, then push on the socket.
2. One media node holds one room. LiveKit room chat is not the log.
3. Auth, accounts, session, and signaling stay in the product server. They are not separate services.
4. Actors hold who is connected and the push path. The log, the file bytes, and the video stay outside the actor.

| File | Finished | Run |
| --- | --- | --- |
| [01-chat-stack.md](01-chat-stack.md) | 2026-11-30 | `wf_01a22e5aab6c7d93b55320903430f4d9` |
| [02-pekko-use-cases.md](02-pekko-use-cases.md) | 2026-11-30 | `wf_01a22e5f6de47143909cb065abc03d67` |
| [03-service-split.md](03-service-split.md) | 2026-12-01 | `wf_01a230a9d0f87651981c854bb5e0441c` |
