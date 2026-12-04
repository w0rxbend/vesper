# Vesper

A place where registered accounts become contacts, then members of standing rooms, talk on a live call, and keep a written log on the room.

## Language

**Account**:
A registered person. Registration is open to strangers.
_Avoid_: User, peer, profile

**Handle**:
The unique public name an account chooses at registration and is found by. It is lowercase letters, digits, and underscores, 3 to 20 characters, and it never changes. It is not the email.
_Avoid_: Username, email, nick

**Display name**:
The editable name shown for an account, 1 to 40 characters. It may be shared by many accounts. Account search matches it as well as the handle.
_Avoid_: Nick, legal name

**Room**:
A durable named place with a stable link, in the sense of a Discord voice channel. It remains when it is empty. It has one creator and at most 8 members. A contact pair has one direct room. The first open creates it and makes both contacts members, with no second invite. Starting a call does not create a room. Declining the ring leaves that room in place.
_Avoid_: Meeting, channel, server, group chat, direct message

**Creator**:
The member who created a room. On a direct room, that is the account that opened it first. The creator may rename that room. In a group room, the creator is the only member who may delete a message.
_Avoid_: Owner, admin, moderator

**Member**:
An account that created a room, was added when a direct room was opened, or accepted an invite to it. Holding the link does not make an account a member.
_Avoid_: Participant, peer, user

**Contact**:
The mutual state of two accounts after both have accepted a contact request. A request may be declined. Removing a contact does not remove either account from rooms they already share. Neither may invite the other into a room, or open a direct room, before they are contacts.
_Avoid_: Friend, follower, peer

**Bookmark**:
A private pin one account keeps on a room it already belongs to, or on any account found in search. A bookmark on an account that is not a contact opens that account's card and a contact request. It notifies nobody and grants no access.
_Avoid_: Favorite, star

**Invite**:
A member's request that a contact become a member of a room. The two accounts must already be contacts. It waits until accepted or revoked. Until it is accepted, that account cannot read the room.
_Avoid_: Share link, friend request

**Call**:
The live voice or video session inside a room. Voice is microphones. Video adds cameras. Any member may start it. The ring is shown only in the open app, and a line on the room log records the start, the mode, and the end. It does not enable anyone's devices, and it keeps no recording after the last member leaves.
_Avoid_: Session, voice chat

**Message**:
An entry in a room's log. The log remains after the call ends. A message may carry formatted text, images, and files. In a direct room, either member may delete any message. In a group room, only the creator may delete a message. A deleted message takes its files with it.
_Avoid_: Chat line, comment

**Deletion request**:
A mark on one group-room message, visible only to the requester and the creator. It ends when the creator accepts, the creator declines, or the requester cancels. Accepting deletes that message. A message has at most one open request.
_Avoid_: Report, flag, moderator queue
