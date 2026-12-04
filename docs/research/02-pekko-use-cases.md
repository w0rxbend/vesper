# Pekko use cases

Record of the 2026-11-30 deep-research run `wf_01a22e5f6de47143909cb065abc03d67`. The text under the rule is the report, unchanged. Read [the index](README.md) before treating any recommendation as the build. Actors for presence, the connection push path, and the live room still match [docs/pekko.md](../pekko.md). Pekko Cluster, Pekko Persistence, and mediasoup as the forwarder do not. [ADR 0006](../adr/0006-livekit-for-the-call.md) replaced the forwarder with the upstream LiveKit Go server.

---

# Research result

**Status: Partial**

Apache Pekko is a fit in 2026 only for this product's live coordination: presence, per-connection push, and per-room signaling. Durable text, member file bytes, and voice or video forwarding should stay outside the actor system. Use the cluster when those live entities must be supervised and moved across nodes. Otherwise a service, Postgres, and a message bus is the smaller backend, because membership failover and serializer rollouts become production work as soon as the cluster sits on the message path.

### What Pekko is now

Apache Pekko is an open-source JVM framework with Java and Scala APIs. It uses the actor model for concurrent, distributed, resilient, and elastic applications, and it includes libraries for persistence, streams, and HTTP. [S1]

It is a fork of Akka 2.6.x from before Akka adopted the Business Source License. Pekko 1.0.0 is based on Akka 2.6.20 and was created after Lightbend put later Akka releases under a Business Software License the project notes call incompatible with open-source use. Package and config names changed from akka to pekko. [S2]

The current core source release is 2.0.0, with Pekko HTTP 2.0.1 and Pekko gRPC 2.0.0, under the Apache License, Version 2.0. The newest ASF catalog revision is 2.0.0, created 2026-11-05; 1.7.1, created 2026-10-03, is also listed. [S3]

Cluster ties actor systems together with a membership protocol. Cluster Sharding distributes stateful entities across members and moves them when members crash or leave. Persistence stores the events that led to an actor's state and restores that state by replay. Streams implements Reactive Streams. Pekko HTTP builds and consumes HTTP services, including streaming, on Pekko Streams. Pekko gRPC generates client and server code from protobuf and serves it with Pekko HTTP and Streams. [S4]

Current docs license the project under the Apache License 2.0, and module project-info tables label the license Apache-2.0. [S5] The Apache Software Foundation lists it as active, maintained by the Apache Pekko PMC, contact dev@pekko.apache.org. [S6]

### Production jobs actors have done

The published cases are Akka systems in this same lineage. They show specific runtime jobs, not a general argument for actors.

LinkedIn's production presence platform creates one actor per online member as a delayed trigger. A heartbeat starts a scheduler in that actor, and the actor publishes offline if the member's key-value entry has expired. [S7]

LinkedIn's 2016 production instant-messaging servers assign one actor to each Server-Sent Events connection. That actor owns the connection lifecycle and is the only path that pushes messages, typing indicators, and read receipts to the client. [S8]

LINE LIVE's production live-comment chat uses three roles: one ChatSupervisor per JVM creates, monitors, and routes inbound messages; one ChatRoomActor per room publishes and stores comments in Redis and forwards client-bound messages; one UserActor per user writes those payloads to that client's WebSocket. It ran on more than 100 server instances, with some streams above 10,000 comments per minute. [S9]

Chatwork, now kubell, adopted Scala and Akka as the framework for Falcon, its production messaging backend, together with HBase, Kafka, and CQRS plus event sourcing, for throughput, latency, and self-healing. The write API accepts post, edit, and delete and writes Kafka events; the read API retrieves messages; a read-model updater builds the HBase read model from those events; Sparrow forwarder notifies the PHP system when that read model is complete. Actor classes are not named. [S10]

Doctolib's production messaging for healthcare providers uses Akka sharding, pub/sub, clustering, and replication to move encrypted messages between servers with no external cache or message queue, at a cited peak of 2,500 patient-data messages per second for 1M+ providers. Actor classes are not named. [S11]

Flowdock's team-chat core-messaging service was built in Scala with Akka by three developers who learned Scala while building it. It had run more than three years, reliably and without real issues, at a routine 1,700 messages per second. Actor roles are not named. [S12]

### What belongs in actors here

An actor holds state, behavior, a mailbox, children, and a supervisor strategy, and the parent applies that strategy. A restart creates in-memory state from scratch unless received messages were persisted and replayed, so persistence is how one entity recovers, not a history API for clients. [S13]

That matches the jobs above that were actually assigned to actors: a presence timer per online member, a connection actor as the only client push path, and a room actor that routes. Cluster sharding is what moves those entities when a member crashes or leaves. Signaling fits there because the application owns the room protocol. Live audio and video do not. mediasoup is not a standalone server; it is a JavaScript API plus C/C++ media workers for ICE, DTLS, and RTP, and it mandates no signaling protocol. Accounts, rooms, invites, and the message log stay in the application, with mediasoup as the forwarder only. [S14]

Member file upload does not belong in actor remoting. Even the large-message channel is limited to a few MB per message. [S15]

Keep the durable transcript in a store clients can query. Falcon already split the write path from an HBase read model. A journal that replays one actor back into memory does not replace that read model.

### Failure modes against a simpler backend

Unresolved unreachable members are not removed by default. Until they are downed, Cluster Singleton and Cluster Sharding do not fail over, and new members do not become Up. A human operator or an external monitor is expected to decide. The removed auto-down behavior could form two clusters, and with Persistence two actors with the same persistenceId can write one journal, which is fatal when those events are replayed. [S16]

Every split-brain strategy can decide wrong. Uncertainty downs more nodes than necessary or all of them, and downed nodes must be started again automatically. The reference defaults are keep-majority, stable-after of 20 seconds, and down-all-when-unstable on, which downs every node if no decision is made within stable-after plus a margin of three quarters of stable-after and at least 4 seconds. Every node must use that same configuration, and a removed node should exit the JVM. [S17]

Cluster messages and persisted events require configured serializers. Java serialization is disabled by default, Pekko does not use it for internal messages, and enabling it in production is highly discouraged because it is slow and attack-prone; a disabled-serializer log should be treated as a possible attack. On classic remoting, an unknown-manifest NotSerializableException or IllegalArgumentException drops the message, and other deserialization exceptions tear down the TCP connection. Artery TCP treats all deserialization exceptions as transient. A safe serializer change takes two rolling updates so old nodes are not sent a serializer id they cannot read, and the serializer id, manifest, and payload must be stored together. [S18]

Doctolib shows a cluster can move messages without a separate bus. That choice still requires someone who will down unreachable nodes, prevent two writers for one persistenceId, restart a fully downed side, and roll serializers in two steps. Those rules are the cost versus a service, Postgres, and a message bus.

Yes only for presence, per-connection push, and per-room signaling, and only if that operational cost is acceptable. The queryable message log, member file bytes, and mediasoup forwarding stay outside.

## Sources
- [S1] "Apache Pekko™" — "https://pekko.apache.org/"
- [S2] "Apache Pekko homepage and Release Notes (1.0.x)" — "https://pekko.apache.org/docs/pekko/current/release-notes/releases-1.0.html"
- [S3] "Download · Apache Pekko™" — "https://pekko.apache.org/download.html"
- [S4] "Overview of Apache Pekko libraries and modules" — "https://pekko.apache.org/docs/pekko/current/typed/guide/modules.html"
- [S5] "Licenses · Apache Pekko Documentation" — "https://pekko.apache.org/docs/pekko/current/project/licenses.html"
- [S6] "Apache Pekko project data (ASF projects JSON)" — "https://projects.apache.org/json/projects/pekko.json"
- [S7] "Now You See Me, Now You Don't: LinkedIn's Real-Time Presence Platform" — "https://www.linkedin.com/blog/engineering/product-design/now-you-see-me-now-you-dont-linkedins-real-time-presence-platf" (independently checked against "Now You See Me, Now You Don’t: LinkedIn’s Real-Time Presence Platform" — "https://www.linkedin.com/blog/engineering/product-design/now-you-see-me-now-you-dont-linkedins-real-time-presence-platf")
- [S8] "Instant Messaging at LinkedIn: Scaling to Hundreds of Thousands of Persistent Connections on One Machine" — "https://www.linkedin.com/blog/engineering/archive/instant-messaging-at-linkedin-scaling-to-hundreds-of-thousands-"
- [S9] "The architecture behind chatting on LINE LIVE" — "https://engineering.linecorp.com/en/blog/the-architecture-behind-chatting-on-line-live"
- [S10] "Chatworkのメッセージング基盤システムのアーキテクチャ" — "https://findy-tools.io/companies/chatwork/69/23"
- [S11] "1M+ Healthcare Providers Rely on Akka via Doctolib" — "https://akka.io/customer-stories/doctolib"
- [S12] "Flowdock scales messaging with Akka" — "https://cdn.featuredcustomers.com/CustomerCaseStudy.document/lightbend_flowdock_14767.pdf"
- [S13] "What is an Actor?" — "https://pekko.apache.org/docs/pekko/current/general/actors.html"
- [S14] "mediasoup v3 Design" — "https://mediasoup.org/documentation/v3/mediasoup/design/"
- [S15] "Artery Remoting" — "https://pekko.apache.org/docs/pekko/current/remoting-artery.html"
- [S16] [S17] "Split Brain Resolver · Apache Pekko Documentation" — "https://pekko.apache.org/docs/pekko/current/split-brain-resolver.html"
- [S18] "Serialization · Apache Pekko Documentation" — "https://pekko.apache.org/docs/pekko/current/serialization.html"

## Coverage and uncertainty
- "Question 1 uncertainty: The inspected Pekko docs and apache.org pages do not date Akka’s license change as 2022. The catalog field \"created\": \"2022-10-24\" is the Pekko project record date, not a stated Akka license-change date."
- "Question 1 uncertainty: The homepage says \"Business Source License\"; the 1.0.0 notes say \"Business Software License.\""
- "Question 1 uncertainty: version-support.html still says 2.0.x milestones are not for production and describes the 2.0.0 full release as not yet done, while the download page and current docs present core 2.0.0 as the published release."
- "Question 1 uncertainty: There is no single version for every module: core 2.0.0, HTTP 2.0.1, and gRPC 2.0.0 are current downloads, while the same page still lists Management 1.2.1 and Connectors 1.3.0, plus some 2.0.0 milestones."
- "Question 1 uncertainty: The Pekko gRPC 2.0.0 overview still says \"Pekko gRPC is still under development.\""
- "Question 1 uncertainty: Claim 2 uses two primary pages; the 2.6.20 and Lightbend wording is on the 1.0.x notes, and the word \"fork\" plus \"Business Source License\" is on the homepage."
- "Question 2 uncertainty: No inspected primary write-up documents Apache Pekko in production for chat, messaging, presence, session routing, or realtime fan-out. Pekko hits were documentation, samples, or design guides."
- "Question 2 uncertainty: Chatwork, Doctolib, and Flowdock document Akka on production messaging but do not name actor classes or per-message routing logic."
- "Question 2 uncertainty: An indexed 2016 eero post on actors for device online status and firmware push returned 404 at the current URL, so it is not cited."
- "Question 2 uncertainty: The current Doctolib page is a vendor story and also adds later Akka Agentic AI Platform marketing; only the sharding and pub/sub messaging sentences are used."
- "Question 2 uncertainty: Klubraum's Akka customer story mentions chat among other microservices but does not say actors perform chat, presence, or fan-out."
- "Question 2 uncertainty: Chatwork's Kafka Summit slides, which mention an Akka supervisor restarting Kafka Streams, were not opened in full."
- "Question 3 uncertainty: No source read here defines account or in-call presence. Pekko cluster membership is node membership, and Distributed Data is a general CRDT replicator, not a presence API."
- "Question 3 uncertainty: Vesper caps each room file at 25 MB, allows only members to fetch the bytes, and deletes the files with the message (docs/adr/0003-attachment-bounds.md). It never names an object store. That 25 MB cap is above Artery’s few-MB message limit, but neither source names the storage product."
- "Question 3 uncertainty: The repo has no Pekko actors. tasks/plan.md is marked stale and describes an earlier call-only scope."
- "Question 3 uncertainty: mediasoup’s design page describes a Node.js API over C++ workers. The stale plan prefers the Rust crate around the same worker, which this tree has not built."
- "Question 3 uncertainty: mediasoup requires the application to signal pause, close, and peer identity, but no source says that signaling process must be a Pekko actor rather than another runtime."
- "Question 3 uncertainty: A correct cluster downing strategy is required so sharding does not run two copies of one entity. The split-brain resolver page was not read, so that operational constraint is not a finding here."
- "Question 4 uncertainty: The phrase yes only for named jobs is not in the Pekko docs. The closest current limit is Cluster Sharding: use it when many stateful actors do not fit on one machine, and prefer a Cluster Singleton when there are only a few."
- "Question 4 uncertainty: Choosing Pekko Cluster does not mention chat or Postgres. The no is for inter-service Cluster messaging versus HTTP, gRPC, or a broker, not a measured cost against a specific chat schema."
- "Question 4 uncertainty: No dollar operating cost or 2025-2026 chat benchmark was found in the Pekko pages inspected. Kubernetes lease availability cost was not used as a claim."
- "Question 4 uncertainty: Artery TCP treats all deserialization exceptions as transient, so the classic-remoting connection teardown does not apply to every deployment."
- "Question 4 uncertainty: The at-most-once sentence is from the message-delivery page, while the between-services recommendation is from Choosing Pekko Cluster. Both were inspected. The claim's single locator is the choosing-cluster page."
- "Claim claim-12 was excluded by verification: Cluster sharding does say one entity actor runs in one place and is addressed by logical id, but the cited page never says per-room or per-account state maps onto those actors.."
- "Claim claim-13 was excluded by verification: The sharding page says persistence can recover state after a move and that entity state is not restored unless made persistent, for example with event sourcing. It does not say recovery is only through Pekko Persistence. It says sharding is typically used with persistence to keep one entity per PersistenceId, not that sharding is what keeps the single writer.."
- "Claim claim-15 was excluded by verification: Persistence Query is not itself the application query side, and a separate read store is highly recommended as the need arises. The page also says simple apps may query through Persistence Query, so a queryable log is not required to stay outside the persistent actor.."
- "Claim claim-20 was excluded by verification: Built-in journal and snapshot plugins are unsuitable for a production cluster, and LevelDB is a deprecated local-filesystem journal whose recommended replacement is JDBC. JDBC's documented plugin ids are jdbc-journal, jdbc-snapshot-store, and jdbc-durable-state-store, not empty. The empty strings are the core default plugin settings.."
- "Claim claim-21 was excluded by verification: The event-sourcing page does state single-writer, default stop on a journal exception, and max-concurrent-recoveries 50. It does not describe a chat entity, deny a normal message table, or say commands and snapshots must stay deserializable as the schema evolves. Only old events are called out as remaining readable.."
- "Claim claim-23 was excluded by verification: Pekko recommends against Cluster between services and names HTTP, gRPC, and Kafka or other connectors. It does not limit Cluster to only one co-deployed service, and the at-most-once tell rule is not stated as a ban on replacing a durable message bus.."
