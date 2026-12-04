# mediasoup forwards the call

Superseded by ADR 0006. The account gate stays. The forwarder does not.

Accepted, then replaced.

The call has to be ours, including the account gate, so Vesper speaks its own signaling over a WebSocket and mediasoup only forwards media. Jitsi already runs a full meeting, and LiveKit already supplies signaling. Both were rejected because the point is ownership of the media path, not a faster clone of Meet. Accounts, rooms, invites, and the message log stay in our server. If the Rust `mediasoup` crate cannot start the worker, that server stays and only the worker child moves to Node `mediasoup` 3. The signaling contract does not change.
