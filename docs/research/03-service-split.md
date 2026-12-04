# Service split

Record of the 2026-12-01 deep-research run `wf_01a230a9d0f87651981c854bb5e0441c`. The text under the rule is the report, unchanged. Read [the index](README.md) before treating any recommendation as the build. Keeping auth, accounts, session, and signaling in one process, and refusing a Kubernetes operator, still match the build. The report's one Rust process and in-process mediasoup do not. [ADR 0006](../adr/0006-livekit-for-the-call.md) is the call: Pekko signs a token, and `livekit/livekit-server` carries the video. Sentences in the report that call the Rust process "the accepted build" describe the repo on 2026-12-01.

---

# Research result

**Status: Partial**

Vesper should stay one Rust server process with SQLite: mediasoup inside that process, and the application owning signaling, accounts, rooms, invites, and the message log. A split of auth, accounts, session, and signaling into their own services, plus a Kubernetes operator that scales mediasoup workers on demand, is the wrong 2026 shape. Keep mediasoup as the forwarder, but only through the Rust crate's in-process workers — not as an external process, and not by speaking FlatBuffers from Scala or any other language. The smallest deploy is that one process. The first component allowed to leave it is a CPU-heavy side workload kept off the forwarder, and only after that workload exists.

### Mechanics the product already has to get right

A mediasoup router is created for a room only when a call starts, and only while that call has at least one connected member. Two members in one call share one router id. The last leave destroys the router and keeps the room row and the log. An empty room has no router. [S1]

A connected member is not durable membership. The router follows who is connected. Declining the ring leaves membership and the log in place, and the room remains when it is empty. [S2]

The forwarder does not own signaling or peers. The application carries mediasoup parameters on its own channel and may associate an account and a WebSocket with transports, producers, and consumers. Closing or pausing a mediasoup object does not notify the other side, so the application has to signal that itself. [S3]

That is already the accepted build. One Rust server process speaks the application's own WebSocket signaling. mediasoup is the media forwarder only. Accounts, rooms, invites, and the message log stay in the application, in SQLite. ADR 0005 is not the build. [S4]

The durable record is the room row and the log. The router is not. Connection, membership, and the account are different facts, and only the application holds them.

### Which splits real systems actually made

Discord deploys Gateway, Guilds, and Voice as separate services. Inside Voice, signaling sits beside the SFU and fully controls it. Clients update voice state on the gateway WebSocket they already have, and open a second WebSocket to the voice server. Auth and accounts are not among the services named in that split. [S5]

Small homeservers are told to stay one monolith process. Synapse workers are extra processes of that same homeserver and still share one database. Login and registration are routes those workers may serve, not a separate auth, accounts, session, or signaling service. The published payoff for the heavy persister workers is homeservers with 50,000 or more concurrent users; short of that, the guidance is smaller servers, not more services. [S6]

LiveKit's smallest deploy is one server with no external dependencies. The application backend mints the join JWT. Signaling and media share one in-memory session. Redis appears only for multi-node, and then so that every client in a room hits the same node. The component later taken out as its own service is egress, because composite transcoding is far more CPU-intensive than forwarding and had to stay off the SFU. [S7]

Auth, account management, session, and signaling are too small to deploy alone here. They all need the same session, the same membership, and the same socket. A network call to re-check that data on every socket message is the cut these systems did not make: signaling stays next to the forwarder, login stays a route on one database, and a room's media clients stay on one node.

### Rules that still apply if a boundary exists

A create or an update has to be idempotent. The client sends an idempotency key so a retry after a connection error does not create a second object or apply the update twice. On Stripe API v1 every POST accepts that key, and a retry with the same key returns the saved response. GET and DELETE need no key, because they are already idempotent. [S8]

A gateway should check a valid, unexpired token itself. It calls an authentication service only when the token is missing, needs renewal, or is invalid, then injects a per-request HMAC-protected identity and does not let the external token past the edge. [S9]

Replicas that must survive a failure go in separate fault domains. A fault domain is one machine, the machines on one Ethernet switch, or the machines that share a power source or a location. Loss of one domain must not take the service down. [S10]

An atomic transaction must not span entities. The entity is the boundary of atomicity. Updates to two entities are separate transactions joined by a message, not one distributed transaction. [S11]

For this product that means the room-and-log store is one atomic boundary, and the mediasoup router is not a second participant in that transaction. These findings do not define a separate at-least-once bus or a second durable log.

### mediasoup stays; the external worker does not

Yes for mediasoup as the forwarder. It has no signaling protocol and no peers, which matches an application that already owns accounts, the log, and the WebSocket. No for running the Rust worker as its own process, and no for driving it by speaking the worker channel from another language.

On crate 0.33.2, each worker is a single-core C++ thread inside the Rust process. A direct transport is a connection between that process and a router in a worker thread. [S12]

The crate stopped launching a separate worker process at 0.7.0, stopped using file-descriptor IPC at 0.9.0, and moved worker messages from JSON to FlatBuffers at 0.13.0. The documented integration is the crate. FlatBuffers is the internal channel. [S13]

The current Node design still uses C/C++ media subprocesses and IPC, and it still tells the application to use the JavaScript API rather than that channel. There, mediasoup is a Node module, not a standalone server. [S14]

The other forwarders in these findings are standalone servers, which pulls session ownership out of the application. Janus clients POST Janus's own JSON session and plugin protocol, including create, attach, message, and a JSEP object. ion-sfu can be called in-process or over gRPC or json-rpc, and the common pattern is a custom signaling service calling gRPC. [S15]

One call already has one router, shared by the members of that call, so that call is not spread across workers. The multi-node rule from the LiveKit deploy is the same pin: every client in a room hits the same node. These findings do not describe moving one live call between workers, and they do not describe what a mid-call worker crash does beyond the rule that destroying the router leaves the room and the log in place.

### What to ship, and what to reject

Smallest deploy: one Rust process, SQLite, mediasoup through the crate (in-process, one core per worker thread), and the application's WebSocket signaling. No operator, no extra auth or session service, no Redis.

Reject, for this product: separately deployed auth, account, session, and signaling services; ADR 0005 as the build; a Kubernetes operator, HPA scheme, or room-assignment service whose job is to create and kill mediasoup worker processes; speaking FlatBuffers, or any other worker channel, from Scala or another language; treating the Rust worker as a child process outside the application; a distributed transaction across the room, the log, and the router; an auth-service call on every socket message when the token is still valid.

The first component allowed to become its own service is an egress-style process that keeps CPU-heavy media work off the forwarder. Signaling does not leave first. If voice were ever split at the scale where Gateway, Guilds, and Voice are different services, signaling would still move with the SFU, not ahead of it. These findings include no maintained mediasoup operator and no metric that should create or delete a worker, so an operator is not the scale path. They also do not cover Slack, Jitsi Videobridge, Pion, or a from-scratch Rust SFU, and those names are not a reason to change the forwarder.

## Sources
- [S1] "Implementation Plan: Vesper" — "/home/worxbend/Projects/vesper/tasks/plan.md"
- [S2] "Vesper tasks" — "/home/worxbend/Projects/vesper/tasks/todo.md" (independently checked against "Implementation Plan: Vesper" — "/home/worxbend/Projects/vesper/tasks/plan.md")
- [S3] "mediasoup :: Communication Between Client and Server" — "https://mediasoup.org/documentation/v3/communication-between-client-and-server/"
- [S4] "mediasoup forwards the call" — "/home/worxbend/Projects/vesper/docs/adr/0001-mediasoup-for-the-call.md"
- [S5] "How Discord Handles Two and Half Million Concurrent Voice Users using WebRTC" — "https://discord.com/blog/how-discord-handles-two-and-half-million-concurrent-voice-users-using-webrtc"
- [S6] "Scaling synapse via workers" — "https://github.com/matrix-org/synapse/blob/develop/docs/workers.md"
- [S7] "LiveKit SFU" — "https://docs.livekit.io/reference/internals/livekit-sfu/"
- [S8] "Idempotent requests" — "https://docs.stripe.com/api/idempotent_requests"
- [S9] "Edge Authentication and Token-Agnostic Identity Propagation" — "https://netflixtechblog.com/edge-authentication-and-token-agnostic-identity-propagation-514e47e0b602"
- [S10] "Describe a Service Fabric cluster by using Cluster Resource Manager" — "https://learn.microsoft.com/en-us/azure/service-fabric/service-fabric-cluster-resource-manager-cluster-description"
- [S11] "Life beyond Distributed Transactions: an Apostate's Opinion" — "https://www.cidrdb.org/cidr2007/papers/cidr07p15.pdf"
- [S12] "mediasoup Rust crate documentation 0.33.2" — "https://docs.rs/mediasoup/latest/mediasoup/"
- [S13] "mediasoup Rust CHANGELOG on branch v3" — "https://github.com/versatica/mediasoup/blob/v3/rust/CHANGELOG.md"
- [S14] "mediasoup v3 Design" — "https://mediasoup.org/documentation/v3/mediasoup/design/"
- [S15] "Janus RESTful, WebSockets, RabbitMQ, MQTT, Nanomsg and UnixSockets API" — "https://janus.conf.meetecho.com/docs/rest.html"

## Coverage and uncertainty
- "Question 1 uncertainty: Commit-then-push and at-most-once live-socket delivery are written in docs/pekko.md and ADR 0005. tasks/plan.md says that proposal is not accepted. ADR 0001 through ADR 0004, the plan, and the tasks never say a row must commit before push, or which actions are consistent versus at-most-once."
- "Question 1 uncertainty: Accepted sources never define presence. They separate a connected member, which gates the router, from durable membership. docs/pekko.md defines presence as the live connection set and says cluster membership is not presence, but that spec is unaccepted."
- "Question 1 uncertainty: The mediasoup client/server page does not require one router per room. Vesper's one-router-while-connected rule comes from tasks/plan.md and tasks/todo.md Task 10."
- "Question 1 uncertainty: At most 8 members, invite-not-link, files at most 25 MB, no TURN, and no recording are accepted constraints in the plan, glossary, ADR 0002, and ADR 0003. They are not a consistency or delivery model."
- "Question 2 uncertainty: No Discord or Slack engineering post read here is a full service inventory, so an unblogged auth or accounts service is possible."
- "Question 2 uncertainty: A March 2026 Discord tracing post shows discord_api calling discord-guilds, which fans out to a discord-sessions service. That is fanout at their current scale, not a per-frame cookie check, and it is not the groups-of-25 design."
- "Question 2 uncertainty: The 50,000-user Synapse figure is from https://matrix.org/blog/2020/11/03/how-we-fixed-synapse-s-scalability/, a different page from workers.md. The Element Synapse fork after the April 2024 archive was not read."
- "Question 2 uncertainty: LiveKit Cloud's distributed mesh later spans one logical session across servers. The single-node doc is the small deploy. Current livekit-server main was not read."
- "Question 2 uncertainty: Slack's June 2024 cookie post says the session cookie is updated on sign-in and sent on HTTP requests. It does not name a session service. It was not used as the realtime-path source."
- "Question 2 uncertainty: docs/pekko.md is marked proposed and not accepted. The accepted build in tasks/plan.md is still the one Rust process."
- "Question 3 uncertainty: The question says “those jobs” and “named systems” but names none; these six pages answer the clauses separately, and no inspected source uses that sentence."
- "Question 3 uncertainty: Helland’s CIDR paper says the positions are personal and do not reflect Amazon.com."
- "Question 3 uncertainty: Service Fabric’s term is “fault domain,” not “failure domain.”"
- "Question 3 uncertainty: kafka.apache.org’s documentation URL redirected; the delivery-semantics sentences were read on Confluent’s page, which says the text was developed at the Apache Software Foundation."
- "Question 3 uncertainty: Netflix’s TechBlog says a large percentage of valid tokens are handled in Zuul and does not state a 95% figure; that number is only in a secondary talk transcript and is omitted."
- "Question 3 uncertainty: The Vesper repo keeps one process in docs/pekko.md and does not state this split."
- "Question 4 uncertainty: The ion-sfu gRPC sentence is from https://github.com/pion/ion-sfu/blob/master/README.md, inspected separately. The Janus claim's locator is the Janus REST page."
- "Question 4 uncertainty: Jitsi Videobridge's README calls it a WebRTC SFU and one of the backend components of the Jitsi Meet stack (https://github.com/jitsi/jitsi-videobridge/blob/master/README.md). Colibri2-without-Jicofo was not fully fetched, so this does not claim an app cannot own client signaling in front of JVB."
- "Question 4 uncertainty: Pion's README describes a pure Go WebRTC API, not an SFU server and not a signaling protocol (https://github.com/pion/webrtc/blob/master/README.md). No official server API for a from-scratch Rust SFU was inspected, and no official source ranks mediasoup against ion-sfu or that approach."
- "Question 4 uncertainty: No official sentence was found that forbids another language from implementing the worker FlatBuffers schema. The documented server APIs are the Node module and the Rust crate. The Rust changelog says the crate uses function calls, not a process channel."
- "Question 4 uncertainty: The docs.rs page shows version 0.33.2 but no calendar date. crates.io API https://crates.io/api/v1/crates/mediasoup records 0.33.2 created_at 2026-11-04T12:44:31.661322Z. Rust CHANGELOG entries are versioned, not calendar-dated."
- "Question 5 uncertainty: ADR 0005 is marked Proposed, and docs/ideas/vesper.md says the Pekko split is not accepted yet. tasks/plan.md remains the build. There is no application code yet, so nothing running enforces one room per worker."
- "Question 5 uncertainty: The new-room node choice is on https://docs.livekit.io/transport/self-hosting/distributed/, not on the Kubernetes page. LiveKit's SFU page also says LiveKit Cloud can host rooms with unlimited participants on a mesh, which is outside the self-hosted one-node room rule."
- "Question 5 uncertainty: Jitsi's own scalable handbook (https://jitsi.github.io/handbook/docs/devops-guide/devops-guide-scalable/) says that when a new conference starts, Jicofo picks a videobridge and schedules the conference on it, but that page is a multi-VM guide and does not document Kubernetes. It was not used as the Kubernetes claim."
- "Question 5 uncertainty: No SFU other than Jitsi and LiveKit is named in the Vesper docs as a media-server alternative. Meet and Discord are named as products, not as Kubernetes room-placement designs."
- "Question 6 uncertainty: OperatorHub's mediasoup keyword page returned no rendered operator list, so an unpublished or differently named third-party mediasoup operator was not exhaustively excluded."
- "Question 6 uncertainty: docs/pekko.md is marked proposed and says not to build from it until accepted; ADR 0001 is the accepted media split and does not mention Kubernetes."
- "Question 6 uncertainty: LiveKit documents drain-on-signal and that killing a hosting instance is disruptive; crash migration of an in-progress room was not verified in server source."
- "Question 6 uncertainty: The livekit-server HPA template was read on the master branch; chart release cadence was not checked beyond current LiveKit docs still directing users to helm.livekit.io."
- "Question 6 uncertainty: Third-party repos such as michaelfig/mediasoup-broadcast-example (single-replica Helm) and woody146/mediasoup-cluster were not assessed as maintained operators."
- "12 malformed or over-cap candidate claim(s) were excluded before verification."
- "Claim claim-0 was excluded by verification: The plan stores sessions in SQLite beside accounts, says the session cookie is HttpOnly and SameSite, says sign-out makes the old cookie fail, and says every signaling message checks the cookie and room membership. It never says the cookie itself is the SQLite session row, or that those two checks are separate gates.."
- "Claim claim-1 was excluded by verification: Task 10 closes the room socket on a missing session or membership, and Task 11 refuses a non-member transport. ADR 0002 and the glossary say holding the link does not admit anyone. The same accepted docs contradict the admission sentence: ADR 0004, Task 5, and the glossary Room entry make both contacts members on the first direct call, with no second invite, so an account can be admitted without creating the room or accepting an invite.."
- "Claim claim-7 was excluded by verification: The post does say a WebSocket spins up a session GenServer, that this fanout was fine for groups of 25 or less, and that one send/2 cost 30–70 microseconds so a large guild publish took 900 ms to 2.1 s. It never says the session is on the node that owns the socket, and it never says the session is not a remote auth service.."
- "Claim claim-8 was excluded by verification: Slack names Channel, Gateway, Admin, and Presence Servers plus a separate Webapp, and the Gateway does fetch the user and channel list from Webapp during socket setup. A later typing event is routed by channel id over the hash ring. The post does not say that event is routed from the loaded in-memory list, and ordinary later messages are sent through the Webapp API.."
- "Claim claim-11 was excluded by verification: The accepted plan is one Rust process, a cap of 8, and a signaling check of the session cookie and room membership. It does not allow a separate mediasoup process: ADR 0001 puts mediasoup inside that process, and the pinned Rust crate uses a worker thread. The 'only separate process' and 'does not own accounts, the log, or browser signaling' wording is from the unaccepted docs/pekko.md.."
- "Claim claim-12 was excluded by verification: Helland says method calls are typically synchronous with the calling thread and the calling object's transaction, and a message is not visible at the destination until the sending transaction commits. He does not say method calls stay synchronous when the work is on separate machines. Across machines, entities are connected by messages, not by a method call inside the caller's transaction.."
- "Claim claim-14 was excluded by verification: The Confluent page still says a non-idempotent resend may append the message again and that Kafka guarantees at-least-once delivery by default. It does not say at-least-once delivery lives in the replicated log. Since Kafka 3.0, enable.idempotence defaults to true, so a missed commit response is deduplicated and is not appended again.."
- "Claim claim-20 was excluded by verification: The v3 README says mediasoup is a Node.js module or Rust crate, handles only the media layer, and mandates no signaling protocol. The FAQ says the application builds the signaling protocol. Neither source says the application owns accounts.."
- "Claim claim-22 was excluded by verification: The client-protocol page, rendered 2026-12-01, does describe LiveKit's WebSocket protobuf signaling at /rtc, with the client sending SignalRequest and the server sending SignalResponse. The stated design goal is that an app need not understand that protocol, not that it not be implemented. The page also does not say that same endpoint is the self-hosted host endpoint.."
