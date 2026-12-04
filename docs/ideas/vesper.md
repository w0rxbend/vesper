# Vesper

## Problem Statement

How might we give registered accounts a standing room they can trust for a real conversation, when Meet and Jitsi already make the call and Discord already makes the contact list?

## Recommended Direction

Vesper is one room model with a contact book in front of it. An account is an email, a password, a unique handle, and an editable display name. Search finds handles and display names, never emails. Two accounts become contacts only when both accept. A bookmark is a private pin. On a stranger it opens a card and a contact request. It never starts a call.

A room holds at most 8 members and outlives an empty call. The link does not admit anyone. A group room is joined by an invite from a member to a contact. A direct call is the one room shared by a contact pair. The first open creates it and makes both people members. Starting voice or video does not create a second room. There is no second chat product.

The log stays after the call. It carries formatted text, images, and other files within the bounds in ADR 0003. In a direct room either member may delete any message. In a group room only the creator may delete, and other members file a deletion request. Voice and video are two ways to start the same call. Any member may start it. The ring stays inside the open app, a log line records it, and nobody's camera or microphone turns on by itself. Screen share is part of the call. LiveKit carries the media and its own media signaling, per ADR 0006. We own identity, rooms, the log, and the ring.

Contacts, bookmarks, and rooms are built before the live call. The version is done when two members finish a conversation they would otherwise have put on Meet.

## Key Assumptions to Validate

- [ ] One official LiveKit server accepts a token that Pekko minted for a member. Test: two signed-in members hear each other on localhost, and an account that is not a member receives no token. ADR 0006.
- [ ] Two browsers on localhost can hear each other with host ICE candidates and no TURN. Test: the voice task, two signed-in members, one room.
- [ ] A specific pair will hold that conversation here. Test: after the call checkpoint, one planned conversation that does not fall back to Meet.
- [ ] Mutual contacts are enough friction for the first users. Test: a declined request never opens a room. This does not prove the app survives open registration by strangers.

## MVP Scope

In: registration, search, mutual contacts, bookmarks, group rooms, one direct room per contact pair, a persistent log with formatted text and bounded files, deletion rules, an in-app ring, voice, video, and screen share for up to 8 members.

Out of the live call until that slice: nothing above is a later version. The call is last in the build order, and it is still the success test.

## Not Doing (and Why)

- A separate direct-message product. A direct call is a room.
- Password-reset email. No mailer in this version.
- A public room directory. Rooms are private. Search is for accounts.
- A block list. Decline and remove are the tools. Shared rooms stay.
- Email or phone push when a call starts. The ring is in the open app, plus a log line.
- Recording. The call keeps no media after the last member leaves.
- TURN. Clients that cannot use UDP use TCP 7881 on the LiveKit host. ADR 0006.
- HTML uploads, executables, and raw HTML in messages. Those are script and malware holes.
- End-to-end encryption. LiveKit forwards the media. This version does not turn encryption on.
- Mobile apps, and more than 8 members in a room.

## Open Questions

None that block the first version. The LiveKit host is one public machine, specified in ADR 0006.
