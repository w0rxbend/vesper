import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useSelf } from "../../app/session.tsx";
import { usePageTitle } from "../../app/usePageTitle.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { Invite, RoomSummary } from "../../lib/api/schemas.ts";
import { formatWhen, joinNames } from "../../lib/format.ts";
import { ROOM_NAME_MAX, roomNameRule } from "../../lib/validate.ts";
import { Avatar } from "../../ui/Avatar.tsx";
import { Button, IconButton } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { EmptyNote, ErrorNote, SkeletonRows } from "../../ui/Notice.tsx";
import { useCall, useCallInRoom } from "../call/CallProvider.tsx";
import { ContactList, ContactRequests, ContactSearch, useBookmarks } from "../people/people.tsx";

export default function HomePage() {
  usePageTitle("Your rooms");
  const self = useSelf();
  const [creating, setCreating] = useState(false);
  const rooms = useQuery({ queryKey: queryKeys.rooms, queryFn: api.rooms, refetchInterval: 30_000 });
  const live = (rooms.data ?? []).filter((room) => room.callMode !== "idle");

  return (
    <div className="flex min-h-0 flex-1 flex-wrap overflow-y-auto scroll-quiet lg:flex-nowrap lg:overflow-hidden">
      <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-7 px-5 py-6 md:px-8 md:py-[30px] lg:overflow-y-auto lg:scroll-quiet">
        <header className="flex flex-wrap items-end gap-4">
          <div>
            <p className="m-0 text-sm text-muted">{greeting(new Date().getHours())}, {self.displayName}</p>
            <h1 className="mt-1 mb-0 text-[34px] font-semibold tracking-[-0.02em]">Your rooms</h1>
          </div>
          <div className="flex-1" />
          <Button tone="primary" icon="plus" onClick={() => setCreating(true)}>
            New room
          </Button>
        </header>
        {live.map((room) => (
          <LiveCallBanner key={room.id} room={room} />
        ))}
        <RoomGrid rooms={rooms.data} error={rooms.isError ? messageOf(rooms.error) : null} onRetry={() => void rooms.refetch()} />
        <PinnedRooms />
        <InviteList />
      </main>
      <aside
        aria-label="People"
        className="flex min-w-[290px] flex-[1_1_340px] flex-col gap-[22px] border-white/6 bg-white/[0.025] px-5 py-6 max-lg:border-t md:px-[22px] md:py-[30px] lg:max-w-[400px] lg:overflow-y-auto lg:border-s lg:scroll-quiet"
      >
        <h2 className="m-0 text-xl font-semibold">People</h2>
        <ContactSearch />
        <ContactRequests />
        <ContactList />
        <Link to="/people" className="text-sm font-semibold">
          Manage contacts and bookmarks
        </Link>
      </aside>
      <NewRoomDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function greeting(hour: number): string {
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function roomTitle(room: RoomSummary): string {
  return room.peer?.displayName ?? room.name;
}

/** A room with a call up: who is in, and the way in. */
function LiveCallBanner({ room }: { readonly room: RoomSummary }) {
  const call = useCall();
  const navigate = useNavigate();
  const detail = useQuery({ queryKey: queryKeys.room(room.id), queryFn: () => api.room(room.id) });
  const title = roomTitle(room);
  const mode = room.callMode === "video" ? "video" : "voice";
  const inThisCall = useCallInRoom(room.id) !== null;
  const participants = detail.data?.call?.participants ?? [];
  const names = participants.map((id) => detail.data?.members.find((member) => member.id === id)?.displayName ?? "Someone");
  const who = names.length === 0 ? "Ringing now" : `${joinNames(names)} ${names.length === 1 ? "is" : "are"} in`;

  const join = () => {
    void navigate(`/rooms/${room.id}`);
    if (!inThisCall) call.openPreJoin({ roomId: room.id, roomName: title, mode, intent: "join" });
  };

  return (
    <section
      aria-label={`Call in progress in ${title}`}
      className="flex flex-wrap items-center gap-4 rounded-card border border-accent/45 bg-[linear-gradient(110deg,rgb(124_92_255/0.28),rgb(255_77_109/0.18))] px-5 py-[18px]"
    >
      <span aria-hidden="true" className="size-3 rounded-full bg-coral shadow-[0_0_0_6px_rgb(255_77_109/0.2)]" />
      <div className="min-w-[200px] flex-1">
        <strong className="text-[15px]">
          {title} is on a {mode} call
        </strong>
        <div className="text-[13px] text-fg-soft">{who}</div>
      </div>
      <Button tone="pearl" onClick={join}>
        {inThisCall ? "Return to call" : "Join call"}
      </Button>
    </section>
  );
}

function RoomGrid({ rooms, error, onRetry }: { readonly rooms: readonly RoomSummary[] | undefined; readonly error: string | null; readonly onRetry: () => void }) {
  if (error !== null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorNote>Your rooms could not load. {error}</ErrorNote>
        <Button size="sm" icon="refresh" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (rooms === undefined) return <SkeletonRows count={3} label="Loading rooms" />;
  if (rooms.length === 0) {
    return <EmptyNote>No rooms yet. Start one with New room, or open a direct room with a contact from the list beside.</EmptyNote>;
  }
  return (
    <ul aria-label="Rooms" className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-4 p-0">
      {rooms.map((room) => (
        <li key={room.id}>
          <RoomCard room={room} />
        </li>
      ))}
    </ul>
  );
}

function RoomCard({ room }: { readonly room: RoomSummary }) {
  const self = useSelf();
  const title = roomTitle(room);
  const liveMode = room.callMode === "idle" ? null : room.callMode;
  return (
    <Link
      to={`/rooms/${room.id}`}
      className="flex h-full flex-col gap-3.5 rounded-card border border-white/7 bg-wash p-[18px] text-fg no-underline transition-colors duration-150 hover:border-accent/45 hover:bg-white/7 hover:text-fg"
    >
      <div className="flex items-center gap-2.5">
        <Avatar id={room.peer?.id ?? room.id} name={title} size={42} shape={room.kind === "direct" ? "circle" : "square"} />
        <div className="min-w-0">
          <strong className="block truncate text-base">{title}</strong>
          <div className="text-xs text-muted">{room.kind === "direct" ? "Direct room" : `Group · ${room.memberCount} ${room.memberCount === 1 ? "member" : "members"}`}</div>
        </div>
        {liveMode === null ? (
          room.lastMessage?.createdAt == null ? null : <span className="ms-auto shrink-0 text-xs text-muted">{formatWhen(room.lastMessage.createdAt)}</span>
        ) : (
          <span className="ms-auto shrink-0 rounded-full bg-coral/16 px-2.5 py-1 text-[11px] font-semibold text-coral-soft">Live</span>
        )}
      </div>
      <p className="m-0 line-clamp-2 text-sm leading-normal text-fg-soft">{previewLine(room, self.id)}</p>
    </Link>
  );
}

function previewLine(room: RoomSummary, selfId: string): string {
  const last = room.lastMessage;
  if (last === null) return "No messages yet.";
  if (last.kind === "call_started") return `${last.body === "video" ? "Video" : "Voice"} call started`;
  if (last.kind === "call_ended") return "Call ended";
  const author = last.authorId === selfId ? "You: " : "";
  return `${author}${last.body.replace(/[*_~`]/g, "").slice(0, 160)}`;
}

function PinnedRooms() {
  const bookmarks = useBookmarks();
  const client = useQueryClient();
  const unpin = useMutation({
    mutationFn: (id: string) => api.removeBookmark(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.bookmarks }),
  });
  const pins = (bookmarks.data ?? []).filter((row) => row.kind === "room");
  if (pins.length === 0) return null;
  return (
    <section aria-labelledby="pinned-rooms" className="flex flex-col gap-3">
      <h2 id="pinned-rooms" className="m-0 text-lg font-semibold">
        Bookmarked rooms
      </h2>
      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
        {pins.map((pin) => (
          <li key={pin.id} className="flex items-center gap-1 rounded-control border border-line bg-wash py-1 ps-3 pe-1">
            <Link to={`/rooms/${pin.roomId}`} className="text-sm font-medium text-fg no-underline">
              {pin.name ?? "Room"}
            </Link>
            <IconButton icon="close" size="sm" label={`Remove bookmark on ${pin.name ?? "room"}`} onClick={() => unpin.mutate(pin.id)} className="border-0 bg-transparent" />
          </li>
        ))}
      </ul>
    </section>
  );
}

function InviteList() {
  const self = useSelf();
  const invites = useQuery({ queryKey: queryKeys.invites, queryFn: api.invites, refetchInterval: 60_000 });
  const waiting = (invites.data ?? []).filter((invite) => invite.toId === self.id && invite.status === "pending");
  if (waiting.length === 0) return null;
  return (
    <section aria-labelledby="room-invites" className="flex flex-col gap-3">
      <h2 id="room-invites" className="m-0 text-lg font-semibold">
        Room invites
      </h2>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {waiting.map((invite) => (
          <InviteRow key={invite.id} invite={invite} />
        ))}
      </ul>
    </section>
  );
}

function InviteRow({ invite }: { readonly invite: Invite }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const accept = useMutation({
    mutationFn: () => api.acceptInvite(invite.id),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.invites });
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      void navigate(`/rooms/${invite.roomId}`);
    },
  });
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-[18px] border border-white/7 bg-wash px-4 py-3.5">
      <div className="min-w-[200px] flex-1 text-sm">
        <strong>{invite.displayName ?? "A contact"}</strong> invited you to{" "}
        {invite.roomName == null ? "a room" : <strong>{invite.roomName}</strong>}
      </div>
      {accept.isError ? <span role="alert" className="text-xs text-coral-soft">{messageOf(accept.error)}</span> : null}
      <Button size="sm" tone="primary" busy={accept.isPending} onClick={() => accept.mutate()}>
        Accept
      </Button>
    </li>
  );
}

function NewRoomDialog({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  return (
    <Dialog open={open} title="New room" description="A room stays when it is empty. Invite up to seven contacts after it is made." onClose={onClose}>
      {open ? <NewRoomForm onClose={onClose} /> : null}
    </Dialog>
  );
}

function NewRoomForm({ onClose }: { readonly onClose: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const create = useMutation({
    mutationFn: (roomName: string) => api.createRoom(roomName),
    onSuccess: (room) => {
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      onClose();
      void navigate(`/rooms/${room.id}`);
    },
  });
  const error = touched ? roomNameRule(name) : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (roomNameRule(name) === null) create.mutate(name.trim());
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Field
        label="Room name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => setTouched(true)}
        error={error}
        maxLength={ROOM_NAME_MAX}
        placeholder="Design sprint"
        autoFocus
        required
      />
      {create.isError ? <ErrorNote>{messageOf(create.error)}</ErrorNote> : null}
      <div className="flex justify-end gap-3">
        <Button tone="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" tone="primary" busy={create.isPending}>
          Create room
        </Button>
      </div>
    </form>
  );
}
