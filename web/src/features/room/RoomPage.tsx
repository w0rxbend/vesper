import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, Suspense, useCallback, useMemo, useState, type DragEvent } from "react";
import { Link, useParams } from "react-router";
import { usePersonCard } from "../../app/directory.ts";
import { useSelf } from "../../app/session.tsx";
import { useRoomView, viewersKey } from "../../app/socket.tsx";
import { usePageTitle } from "../../app/usePageTitle.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { ApiError, messageOf } from "../../lib/api/http.ts";
import type { LiveMode, Room } from "../../lib/api/schemas.ts";
import { joinNames } from "../../lib/format.ts";
import { PRESENCE_LABEL } from "../../ui/Avatar.tsx";
import { Button, IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Sheet } from "../../ui/Sheet.tsx";
import { useMediaQuery } from "../../ui/useMediaQuery.ts";
import { useCall, useCallInRoom } from "../call/CallProvider.tsx";
import type { StageLayout } from "../call/CallStage.tsx";
import type { CallInRoom } from "../call/callState.ts";
import { LazyRoomCallArea } from "../call/lazyCall.tsx";
import { useCallClock } from "../call/useCallClock.ts";
import { PersonAvatar } from "../people/PersonAvatar.tsx";
import { usePinnedRooms } from "../rooms/rooms.ts";
import { RoomSearchBar } from "../search/RoomSearchBar.tsx";
import { useRoomSearch } from "../search/useRoomSearch.ts";
import { Composer } from "./Composer.tsx";
import { RoomLog } from "./RoomLog.tsx";
import { MEMBER_LIMIT, RoomSettingsDialog } from "./RoomSettingsDialog.tsx";
import { useSendQueue } from "./useRoomMessages.ts";

export default function RoomPage() {
  const { roomId = "" } = useParams();
  // Remount per room so log scroll state, drafts, and dialogs never leak between rooms.
  return <RoomScreen key={roomId} roomId={roomId} />;
}

function RoomScreen({ roomId }: { readonly roomId: string }) {
  const self = useSelf();
  const room = useQuery({ queryKey: queryKeys.room(roomId), queryFn: () => api.room(roomId) });
  usePageTitle(room.data === undefined ? "Room" : roomTitle(room.data, self.id));
  if (room.isPending) {
    return <p role="status" className="m-0 p-8 text-sm text-muted">Opening the room…</p>;
  }
  if (room.isError) return <RoomUnavailable error={room.error} onRetry={() => void room.refetch()} />;
  return <RoomView room={room.data} />;
}

function RoomUnavailable({ error, onRetry }: { readonly error: unknown; readonly onRetry: () => void }) {
  const denied = error instanceof ApiError && (error.status === 403 || error.status === 404);
  return (
    <main className="grid flex-1 place-items-center p-8">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <h1 className="m-0 text-2xl font-semibold">{denied ? "This room is not open to you" : "The room could not load"}</h1>
        <p className="m-0 text-sm text-muted">
          {denied ? "Only members can read a room. Ask a member to invite you; you need to be their contact first." : messageOf(error)}
        </p>
        {denied ? (
          <Link to="/" className="font-semibold">
            Back to your rooms
          </Link>
        ) : (
          <Button icon="refresh" onClick={onRetry}>
            Try again
          </Button>
        )}
      </div>
    </main>
  );
}

export function roomTitle(room: Room, selfId: string): string {
  if (!room.direct) return room.name;
  return room.members.find((member) => member.id !== selfId)?.displayName ?? room.name;
}

function RoomView({ room }: { readonly room: Room }) {
  // Joined only once the room loaded: the server refuses the live feed of a room the account
  // is not a member of, and a refused join must not be retried on every reconnect.
  useRoomView(room.id);
  const self = useSelf();
  const call = useCall();
  const inCall = useCallInRoom(room.id);
  const wide = useMediaQuery("(min-width: 1024px)");
  const [layout, setLayout] = useState<StageLayout | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const title = roomTitle(room, self.id);
  const names = useMemo(() => new Map(room.members.map((member) => [member.id, member.displayName])), [room.members]);
  const nameOf = useCallback((accountId: string) => names.get(accountId) ?? "Former member", [names]);
  // With no explicit choice, a shared screen switches the stage to the speaker layout.
  const [screenShared, setScreenShared] = useState(false);
  const effectiveLayout: StageLayout = layout ?? (screenShared ? "speaker" : "grid");
  const callUp = room.callMode !== "idle";

  const start = (mode: LiveMode) => call.openPreJoin({ roomId: room.id, roomName: title, mode, intent: callUp ? "join" : "start" });
  const runningMode: LiveMode = room.call?.mode === "video" || room.callMode === "video" ? "video" : "voice";

  const log = <LogPanel room={room} title={title} nameOf={nameOf} />;

  return (
    <div className="flex min-h-0 flex-1">
      <main className="flex min-w-0 flex-[999_1_560px] flex-col gap-4 px-4 pt-4 pb-4 md:px-[26px] md:pt-[22px] md:pb-6">
        <RoomHeader
          room={room}
          title={title}
          inCall={inCall}
          layout={effectiveLayout}
          onLayout={setLayout}
          onStart={start}
          onJoin={() => start(runningMode)}
          onSettings={() => setSettingsOpen(true)}
        />
        {inCall === null ? (
          <div className="-mx-4 flex min-h-0 flex-1 flex-col md:-mx-[26px] md:-mb-6">
            {callUp ? <CallUpBanner room={room} nameOf={nameOf} onJoin={() => start(runningMode)} /> : null}
            <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">{log}</div>
          </div>
        ) : (
          <Suspense fallback={<JoiningNote />}>
            {call.room === null ? (
              <JoiningNote />
            ) : (
              <LazyRoomCallArea
                room={call.room}
                call={inCall}
                layout={effectiveLayout}
                members={room.members}
                onOpenLog={wide ? undefined : () => setLogOpen(true)}
                onScreenShared={setScreenShared}
              />
            )}
          </Suspense>
        )}
      </main>
      {inCall !== null && wide ? (
        <aside aria-label="Room log" className="flex w-[380px] shrink-0 flex-col border-s border-line bg-wash xl:w-[420px]">
          {log}
        </aside>
      ) : null}
      {inCall !== null && !wide ? (
        <Sheet open={logOpen} title="Room log" onClose={() => setLogOpen(false)}>
          {logOpen ? log : null}
        </Sheet>
      ) : null}
      <RoomSettingsDialog room={room} open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}

type HeaderProps = {
  readonly room: Room;
  readonly title: string;
  readonly inCall: CallInRoom | null;
  readonly layout: StageLayout;
  readonly onLayout: (layout: StageLayout) => void;
  readonly onStart: (mode: LiveMode) => void;
  readonly onJoin: () => void;
  readonly onSettings: () => void;
};

function RoomHeader({ room, title, inCall, layout, onLayout, onStart, onJoin, onSettings }: HeaderProps) {
  const selfId = useSelf().id;
  const callUp = room.callMode !== "idle";
  const inCount = room.call?.participants.length ?? 0;
  const clock = useCallClock(inCall?.phase === "live" ? inCall.connectedAt : null);
  const mode = room.callMode === "video" ? "Video" : "Voice";
  return (
    // On phones everything stays on one row so the log keeps the height; the title truncates, the
    // member chip and pin button give way (pinning is also on the room list), and the banner below
    // carries the call state and its Join button.
    <header className="flex items-center gap-x-3 gap-y-3 md:flex-wrap md:gap-x-4">
      <Link to="/" aria-label="Back to your rooms" className="grid size-9 place-items-center rounded-chip text-fg-soft hover:bg-wash-strong md:hidden">
        <Icon name="chevronLeft" />
      </Link>
      {room.direct ? <DirectPeerAvatar room={room} /> : null}
      <div className="flex min-w-0 flex-col">
        <h1 className="m-0 min-w-0 truncate text-[22px] font-semibold md:text-2xl">{title}</h1>
        {room.direct ? <PeerStatus room={room} selfId={selfId} /> : null}
      </div>
      <span className="hidden rounded-full bg-mint/14 px-[11px] py-[5px] text-xs font-semibold text-mint-soft md:inline">
        {room.direct ? "Direct room" : `Group · ${room.members.length} of ${MEMBER_LIMIT} members`}
      </span>
      {callUp ? (
        <span
          className={cx(
            "shrink-0 items-center gap-2 rounded-full bg-coral/14 px-[11px] py-[5px] text-xs font-semibold text-coral-soft",
            inCall === null ? "hidden md:inline-flex" : "inline-flex",
          )}
        >
          <span aria-hidden="true" className="size-[7px] rounded-full bg-coral motion-safe:animate-pulse" />
          {mode} call
          {clock === null ? (inCount > 0 ? ` · ${inCount} in` : "") : ` · ${clock}`}
        </span>
      ) : null}
      <div className="flex-1" />
      <div className="flex shrink-0 items-center gap-2">
        {inCall?.phase === "live" ? (
          <LayoutToggle layout={layout} onLayout={onLayout} />
        ) : inCall !== null ? null : callUp ? (
          <Button tone="primary" icon="phone" onClick={onJoin} className="max-md:hidden">
            Join call
          </Button>
        ) : (
          <>
            <IconButton icon="mic" label="Start a voice call" onClick={() => onStart("voice")} />
            <IconButton icon="camera" label="Start a video call" onClick={() => onStart("video")} />
          </>
        )}
        <PinButton room={room} title={title} />
        <IconButton icon={room.direct ? "sliders" : "invite"} label={room.direct ? "Room details" : "Members and invites"} onClick={onSettings} />
      </div>
    </header>
  );
}

function DirectPeerAvatar({ room }: { readonly room: Room }) {
  const selfId = useSelf().id;
  const peer = room.members.find((member) => member.id !== selfId);
  if (peer === undefined) return null;
  return <PersonAvatar id={peer.id} name={peer.displayName} avatarUrl={peer.avatarUrl} size={36} />;
}

function LayoutToggle({ layout, onLayout }: { readonly layout: StageLayout; readonly onLayout: (layout: StageLayout) => void }) {
  const options: readonly { readonly value: StageLayout; readonly label: string }[] = [
    { value: "grid", label: "Grid" },
    { value: "speaker", label: "Speaker" },
  ];
  return (
    <div role="group" aria-label="Layout" className="flex gap-1.5 rounded-control border border-line bg-wash p-1">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={layout === option.value}
          onClick={() => onLayout(option.value)}
          className={cx(
            "cursor-pointer rounded-[10px] px-3 py-[7px] text-[13px] font-medium transition-colors",
            layout === option.value ? "bg-accent-strong text-on-accent" : "text-muted hover:text-fg",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Pins the room to the top of the room list (settings rooms.pinned). */
function PinButton({ room, title }: { readonly room: Room; readonly title: string }) {
  const pins = usePinnedRooms();
  const pinned = pins.isPinned(room.id);
  return (
    <IconButton
      icon="pin"
      filled={pinned}
      label={pinned ? `Unpin ${title}` : `Pin ${title}`}
      aria-pressed={pinned}
      onClick={() => pins.toggle(room.id)}
      className={cx("max-md:hidden", pinned && "!border-accent/50 !bg-accent/22 !text-fg")}
    />
  );
}

/** The other member of a direct room: presence and status text under the title. */
function PeerStatus({ room, selfId }: { readonly room: Room; readonly selfId: string }) {
  const peer = room.members.find((member) => member.id !== selfId);
  const card = usePersonCard(peer?.id ?? "");
  if (peer === undefined || (card.presence === null && card.statusText === null)) return null;
  return (
    <span className="min-w-0 truncate text-xs text-muted">
      {card.presence === null ? null : PRESENCE_LABEL[card.presence]}
      {card.presence !== null && card.statusText !== null ? " · " : null}
      {card.statusText}
    </span>
  );
}

function CallUpBanner({ room, nameOf, onJoin }: { readonly room: Room; readonly nameOf: (id: string) => string; readonly onJoin: () => void }) {
  const participants = room.call?.participants ?? [];
  const mode = room.callMode === "video" ? "video" : "voice";
  const who = participants.length === 0 ? `A ${mode} call is starting.` : `${joinNames(participants.map(nameOf))} ${participants.length === 1 ? "is" : "are"} on a ${mode} call.`;
  return (
    <div className="mx-4 mb-2 flex items-center gap-3 rounded-[18px] border border-accent/45 bg-linear-110 from-accent/24 to-coral/14 px-4 py-2 md:mx-[26px] md:flex-wrap md:py-3">
      <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-coral ring-5 ring-coral/20" />
      <p className="m-0 min-w-0 flex-1 truncate text-sm md:whitespace-normal">
        {who}
        <span className="max-md:hidden"> Your microphone stays off until you join.</span>
      </p>
      <Button size="sm" tone="pearl" onClick={onJoin}>
        Join call
      </Button>
    </div>
  );
}

/** Shown while the call code loads or the first ticket is requested. */
function JoiningNote() {
  return (
    <>
      <p role="status" className="m-0 text-sm text-muted">
        Joining the call…
      </p>
      <div className="flex-1" />
    </>
  );
}

type LogPanelProps = { readonly room: Room; readonly title: string; readonly nameOf: (id: string) => string };

/** Log plus composer, with file drop anywhere on it. Memoized: call events re-render the page, not the log. */
const LogPanel = memo(function LogPanel({ room, title, nameOf }: LogPanelProps) {
  const self = useSelf();
  const queue = useSendQueue(room.id);
  const search = useRoomSearch(room);
  const [dragging, setDragging] = useState(false);
  const [dropped, setDropped] = useState<readonly File[]>([]);
  const takeDropped = useCallback(() => setDropped([]), []);

  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    setDragging(true);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) setDropped(files);
  };

  return (
    <section
      aria-label="Room log"
      onDragOver={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
      className="relative flex min-h-0 flex-1 flex-col"
    >
      <LogHeader room={room} nameOf={nameOf} onSearch={search.openSearch} />
      {search.open ? (
        <RoomSearchBar
          query={search.query}
          onQuery={search.setQuery}
          announcement={search.announcement}
          snippet={search.snippet}
          notice={search.notice}
          focusToken={search.focusToken}
          onStep={search.step}
          onClose={search.close}
        />
      ) : null}
      <RoomLog
        room={room}
        selfId={self.id}
        nameOf={nameOf}
        pending={queue.pending}
        onRetry={queue.retry}
        onDiscard={queue.discard}
        matches={search.matches}
      />
      <Composer roomName={title} onSend={queue.send} dropped={dropped} onDroppedTaken={takeDropped} uploadErrors={queue.uploadErrors} />
      {dragging ? (
        <div className="pointer-events-none absolute inset-2 z-10 grid animate-fade place-items-center rounded-[20px] border-2 border-dashed border-accent bg-ink/80 text-sm font-semibold text-accent-soft">
          Drop files to attach them
        </div>
      ) : null}
    </section>
  );
});

type LogHeaderProps = { readonly room: Room; readonly nameOf: (id: string) => string; readonly onSearch: () => void };

function LogHeader({ room, nameOf, onSearch }: LogHeaderProps) {
  const client = useQueryClient();
  const viewers = useQuery({
    queryKey: viewersKey(room.id),
    queryFn: () => client.getQueryData<readonly string[]>(viewersKey(room.id)) ?? [],
    staleTime: Number.POSITIVE_INFINITY,
  });
  const here = (viewers.data ?? []).filter((id) => room.members.some((member) => member.id === id));
  const avatarOf = (id: string) => room.members.find((member) => member.id === id)?.avatarUrl ?? null;
  return (
    // Phones hide the heading visually. Search stays even when nobody else is here.
    <div className="flex items-center gap-3 px-5 pt-1 pb-2 md:pt-5 md:pb-3.5">
      <h2 className="m-0 text-[17px] font-semibold max-md:sr-only">Room log</h2>
      {here.length === 0 ? null : (
        <div className="ms-auto flex items-center" role="img" aria-label={`Here now: ${joinNames(here.map(nameOf))}`}>
          {here.slice(0, 5).map((id) => (
            <PersonAvatar key={id} id={id} name={nameOf(id)} avatarUrl={avatarOf(id)} size={30} showPresence={false} className="-ms-2 border-2 border-panel first:ms-0" />
          ))}
        </div>
      )}
      <IconButton
        icon="search"
        size="sm"
        label="Search this room"
        onClick={onSearch}
        className={cx(here.length === 0 && "ms-auto")}
      />
    </div>
  );
}

