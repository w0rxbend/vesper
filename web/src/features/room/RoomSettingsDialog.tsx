import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useSelf } from "../../app/session.tsx";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { Invite, PublicAccount, Room } from "../../lib/api/schemas.ts";
import { ROOM_NAME_MAX, roomNameRule } from "../../lib/validate.ts";
import { PersonAvatar } from "../people/PersonAvatar.tsx";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { EmptyNote, ErrorNote } from "../../ui/Notice.tsx";
import { useContacts } from "../people/people.tsx";

export const MEMBER_LIMIT = 8;

type SettingsProps = { readonly room: Room; readonly open: boolean; readonly onClose: () => void };

/** Rename (creator only), the member list, and invites for a room. */
export function RoomSettingsDialog({ room, open, onClose }: SettingsProps) {
  const self = useSelf();
  const creator = room.creatorId === self.id;
  return (
    <Dialog
      open={open}
      title={room.direct ? "Direct room" : "Room settings"}
      description={room.direct ? "A direct room belongs to the two of you." : `${room.members.length} of ${MEMBER_LIMIT} members.`}
      onClose={onClose}
      className="w-[min(100%-2rem,34rem)]"
    >
      {open ? (
        <div className="flex flex-col gap-7">
          {creator && !room.direct ? <RenameForm room={room} /> : null}
          <MemberList room={room} />
          {room.direct ? null : <InviteSection room={room} />}
        </div>
      ) : null}
    </Dialog>
  );
}

function RenameForm({ room }: { readonly room: Room }) {
  const client = useQueryClient();
  const [name, setName] = useState(room.name);
  const [touched, setTouched] = useState(false);
  const rename = useMutation({
    mutationFn: (next: string) => api.renameRoom(room.id, next),
    onSuccess: (updated) => {
      client.setQueryData(queryKeys.room(room.id), updated);
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
    },
  });
  const error = touched ? roomNameRule(name) : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (roomNameRule(name) === null) rename.mutate(name.trim());
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <div className="flex items-end gap-2">
        <Field
          label="Room name"
          value={name}
          maxLength={ROOM_NAME_MAX}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setTouched(true)}
          error={error}
          className="flex-1"
        />
        <Button type="submit" tone="primary" busy={rename.isPending} disabled={name.trim() === room.name} className={error === null ? "" : "mb-6"}>
          Rename
        </Button>
      </div>
      {rename.isError ? <ErrorNote>{messageOf(rename.error)}</ErrorNote> : null}
      {rename.isSuccess ? <p role="status" className="m-0 text-xs text-mint-soft">Renamed.</p> : null}
    </form>
  );
}

function MemberList({ room }: { readonly room: Room }) {
  return (
    <section aria-labelledby="members-heading" className="flex flex-col gap-3">
      <h3 id="members-heading" className="m-0 text-[13px] font-semibold text-fg-soft">
        Members
      </h3>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {room.members.map((member) => (
          <li key={member.id} className="flex items-center gap-3">
            <PersonAvatar id={member.id} name={member.displayName} avatarUrl={member.avatarUrl} size={34} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{member.displayName}</div>
              <div className="truncate text-xs text-muted">@{member.handle}</div>
            </div>
            {member.id === room.creatorId ? <span className="rounded-full bg-wash-strong px-2 py-0.5 text-[11px] text-fg-soft">Creator</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function InviteSection({ room }: { readonly room: Room }) {
  const self = useSelf();
  const contacts = useContacts();
  const invites = useQuery({ queryKey: queryKeys.invites, queryFn: api.invites });
  const memberIds = new Set(room.members.map((member) => member.id));
  const sent = (invites.data ?? []).filter((invite) => invite.roomId === room.id && invite.fromId === self.id && invite.status === "pending");
  const invitedIds = new Set(sent.map((invite) => invite.toId));
  const candidates = (contacts.data ?? []).filter((contact) => !memberIds.has(contact.id) && !invitedIds.has(contact.id));
  // Declined invites stay visible to the inviter; inviting the person again makes a new invite.
  const declined = [
    ...new Map(
      (invites.data ?? [])
        .filter((invite) => invite.roomId === room.id && invite.fromId === self.id && invite.status === "declined")
        .filter((invite) => !memberIds.has(invite.toId) && !invitedIds.has(invite.toId))
        .map((invite) => [invite.toId, invite]),
    ).values(),
  ];
  const full = room.members.length >= MEMBER_LIMIT;

  return (
    <section aria-labelledby="invite-heading" className="flex flex-col gap-3">
      <h3 id="invite-heading" className="m-0 text-[13px] font-semibold text-fg-soft">
        Invite a contact
      </h3>
      {full ? (
        <EmptyNote>This room has {MEMBER_LIMIT} members, the most a room can hold.</EmptyNote>
      ) : contacts.isPending ? (
        <p className="m-0 text-sm text-muted">Loading contacts…</p>
      ) : candidates.length === 0 ? (
        <EmptyNote>Every contact is already here or invited. Only contacts can be invited.</EmptyNote>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {candidates.map((contact) => (
            <InviteRow key={contact.id} room={room} contact={contact} />
          ))}
        </ul>
      )}
      {sent.length === 0 ? null : (
        <>
          <h3 className="m-0 mt-2 text-[13px] font-semibold text-fg-soft">Waiting to accept</h3>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {sent.map((invite) => (
              <SentInviteRow key={invite.id} invite={invite} />
            ))}
          </ul>
        </>
      )}
      {declined.length === 0 ? null : (
        <>
          <h3 className="m-0 mt-2 text-[13px] font-semibold text-fg-soft">Declined</h3>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {declined.map((invite) => (
              <li key={invite.id} className="flex items-center gap-3">
                <PersonAvatar id={invite.toId} name={invite.displayName ?? "A contact"} size={34} />
                <div className="min-w-0 flex-1 truncate text-sm">{invite.displayName ?? "A contact"}</div>
                <span className="rounded-full bg-wash-strong px-2 py-0.5 text-[11px] text-fg-soft">Declined</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function InviteRow({ room, contact }: { readonly room: Room; readonly contact: PublicAccount }) {
  const client = useQueryClient();
  const invite = useMutation({
    mutationFn: () => api.inviteContact(room.id, contact.id),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.invites }),
  });
  return (
    <li className="flex items-center gap-3">
      <PersonAvatar id={contact.id} name={contact.displayName} avatarUrl={contact.avatarUrl} size={34} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{contact.displayName}</div>
        {invite.isError ? <div role="alert" className="text-xs text-coral-soft">{messageOf(invite.error)}</div> : <div className="truncate text-xs text-muted">@{contact.handle}</div>}
      </div>
      <Button size="sm" tone="primary" icon="invite" busy={invite.isPending} onClick={() => invite.mutate()}>
        Invite
      </Button>
    </li>
  );
}

function SentInviteRow({ invite }: { readonly invite: Invite }) {
  const client = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => api.revokeInvite(invite.id),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.invites }),
  });
  const name = invite.displayName ?? "A contact";
  return (
    <li className="flex items-center gap-3">
      <PersonAvatar id={invite.toId} name={name} size={34} />
      <div className="min-w-0 flex-1 truncate text-sm">{name}</div>
      {revoke.isError ? <span role="alert" className="text-xs text-coral-soft">{messageOf(revoke.error)}</span> : null}
      <Button size="sm" tone="quiet" busy={revoke.isPending} onClick={() => revoke.mutate()}>
        Revoke
      </Button>
    </li>
  );
}
