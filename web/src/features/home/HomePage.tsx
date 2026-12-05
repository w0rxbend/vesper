import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useViewTransition } from "../../app/motion.ts";
import { useSelf } from "../../app/session.tsx";
import { usePageTitle } from "../../app/usePageTitle.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { Invite, RoomSummary } from "../../lib/api/schemas.ts";
import { formatWhen, joinNames } from "../../lib/format.ts";
import { Avatar } from "../../ui/Avatar.tsx";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { EmptyNote, ErrorNote, SkeletonRows } from "../../ui/Notice.tsx";
import { useCall, useCallInRoom } from "../call/CallProvider.tsx";
import { FavoritesStrip } from "../people/Favorites.tsx";
import { ContactList, ContactRequests, ContactSearch } from "../people/people.tsx";
import { PersonAvatar } from "../people/PersonAvatar.tsx";
import { NewRoomDialog } from "../rooms/NewRoomDialog.tsx";
import { roomTitle } from "../rooms/roomListModel.ts";
import { previewLine, UnreadBadge } from "../rooms/RoomRow.tsx";
import { useRooms } from "../rooms/rooms.ts";

export default function HomePage() {
  usePageTitle("Your rooms");
  const self = useSelf();
  const [creating, setCreating] = useState(false);
  const rooms = useRooms();
  const live = (rooms.data ?? []).filter((room) => room.callMode !== "idle");

  return (
    <div className="flex min-h-0 flex-1 flex-wrap overflow-y-auto scroll-quiet lg:flex-nowrap lg:overflow-hidden">
      <main className="flex min-w-0 flex-[999_1_520px] flex-col gap-7 px-5 py-6 md:px-8 md:py-[30px] lg:overflow-y-auto lg:scroll-quiet">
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
        <InviteList />
        <FavoritesStrip />
        <RoomGrid rooms={rooms.data} error={rooms.isError ? messageOf(rooms.error) : null} onRetry={() => void rooms.refetch()} />
      </main>
      <aside
        aria-label="People"
        className="flex min-w-[280px] flex-[1_1_320px] flex-col gap-[22px] border-line bg-wash px-5 py-6 max-lg:border-t md:px-[22px] md:py-[30px] lg:max-w-[380px] lg:overflow-y-auto lg:border-s lg:scroll-quiet"
      >
        <h2 className="m-0 text-xl font-semibold">People</h2>
        <ContactSearch />
        <ContactRequests />
        <ContactList />
        <Link to="/people" className="text-sm font-semibold">
          Manage contacts and favorites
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
      className="flex flex-wrap items-center gap-4 rounded-card border border-accent/45 bg-linear-110 from-accent/28 to-coral/18 px-5 py-[18px]"
    >
      <span aria-hidden="true" className="size-3 rounded-full bg-coral ring-6 ring-coral/20" />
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
    <ul aria-label="All rooms" className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(260px,100%),1fr))] gap-4 p-0">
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
  const transition = useViewTransition();
  const title = roomTitle(room);
  const liveMode = room.callMode === "idle" ? null : room.callMode;
  return (
    <Link
      to={`/rooms/${room.id}`}
      viewTransition={transition}
      className="flex h-full flex-col gap-3.5 rounded-card border border-line bg-wash p-[18px] text-fg no-underline transition-colors duration-150 hover:border-accent/45 hover:bg-wash-strong hover:text-fg"
    >
      <div className="flex items-center gap-2.5">
        {room.kind === "direct" && room.peer !== null ? (
          <PersonAvatar id={room.peer.id} name={title} avatarUrl={room.peer.avatarUrl} size={42} />
        ) : (
          <Avatar id={room.id} name={title} size={42} shape="square" />
        )}
        <div className="min-w-0">
          <strong className={cx("block truncate text-base", room.unreadCount > 0 && "font-bold")}>{title}</strong>
          <div className="text-xs text-muted">{room.kind === "direct" ? "Direct room" : `Group · ${room.memberCount} ${room.memberCount === 1 ? "member" : "members"}`}</div>
        </div>
        {liveMode === null ? (
          room.lastMessage?.createdAt == null ? null : <span className="ms-auto shrink-0 text-xs text-muted">{formatWhen(room.lastMessage.createdAt)}</span>
        ) : (
          <span className="ms-auto shrink-0 rounded-full bg-coral/16 px-2.5 py-1 text-[11px] font-semibold text-coral-soft">Live</span>
        )}
        {room.unreadCount > 0 ? <UnreadBadge count={room.unreadCount} /> : null}
      </div>
      <p className="m-0 line-clamp-2 text-sm leading-normal text-fg-soft">{previewLine(room, self.id)}</p>
    </Link>
  );
}

/** Invites waiting on this account. Live invite frames refresh the list (app/socket.tsx). */
function InviteList() {
  const self = useSelf();
  const location = useLocation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const invites = useQuery({ queryKey: queryKeys.invites, queryFn: api.invites, refetchInterval: 60_000 });
  const waiting = (invites.data ?? []).filter((invite) => invite.toId === self.id && invite.status === "pending");
  const hasInvites = waiting.length > 0;
  // "See invites" in the invite toast links here.
  useEffect(() => {
    if (location.hash !== "#room-invites" || !hasInvites) return;
    headingRef.current?.scrollIntoView({ block: "start" });
    headingRef.current?.focus();
  }, [location.hash, hasInvites]);
  if (!hasInvites) return null;
  return (
    <section aria-labelledby="room-invites" className="flex flex-col gap-3">
      <h2 ref={headingRef} id="room-invites" tabIndex={-1} className="m-0 text-lg font-semibold">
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
  const decline = useMutation({
    mutationFn: () => api.declineInvite(invite.id),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.invites }),
  });
  const error = accept.error ?? decline.error;
  const busy = accept.isPending || decline.isPending;
  const inviter = { id: invite.inviter?.id ?? invite.fromId, name: invite.inviter?.displayName ?? invite.displayName ?? "A contact" };
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-[18px] border border-accent/35 bg-accent/10 px-4 py-3.5">
      <PersonAvatar id={inviter.id} name={inviter.name} size={36} />
      <div className="min-w-[180px] flex-1 text-sm">
        <strong>{inviter.name}</strong> invited you to {invite.roomName == null ? "a room" : <strong>{invite.roomName}</strong>}
      </div>
      {error === null ? null : <span role="alert" className="text-xs text-coral-soft">{messageOf(error)}</span>}
      <Button size="sm" tone="ghost" busy={decline.isPending} disabled={busy} onClick={() => decline.mutate()} aria-label={`Decline the invite to ${invite.roomName ?? "the room"}`}>
        Decline
      </Button>
      <Button size="sm" tone="primary" busy={accept.isPending} disabled={busy} onClick={() => accept.mutate()} aria-label={`Accept the invite to ${invite.roomName ?? "the room"}`}>
        Accept
      </Button>
    </li>
  );
}
