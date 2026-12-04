# Pekko runs the live room

Proposed, not accepted. `tasks/plan.md` stays the build. Do not implement this file instead of that plan.

The application is one Scala process on Apache Pekko 2.0. It owns accounts, contacts, rooms, invites, the message log, and the text WebSocket. ADR 0006 replaces the mediasoup child. LiveKit's Go server carries the call. Pekko only signs join tokens. It does not see the video bytes, and it does not speak a mediasoup worker channel.

SQLite holds the durable rows, as the plan already says. Pekko Persistence does not. A room actor holds only who is connected and the live call. The message row is committed before any socket push. Cluster stays off while one machine holds every room. Turning it on is a later decision, because an unreachable node is not removed by default and two writers of one entity can corrupt a journal.

If accepted, this would replace the product server in `tasks/plan.md`. It does not replace SQLite, the local file directory, or markdown. ADR 0006 owns the call. Pekko keeps identity, rooms, the log, and the ring. ADR 0002, ADR 0003, and ADR 0004 are unchanged. The behavior is specified in `docs/pekko.md`.
