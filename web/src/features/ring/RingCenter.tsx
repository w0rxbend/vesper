import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer } from "react";
import { useNavigate } from "react-router";
import { useSelf } from "../../app/session.tsx";
import { useRoomSocket, useSocketFrames } from "../../app/socket.tsx";
import { api, queryKeys } from "../../lib/api/client.ts";
import type { ServerFrame } from "../../lib/socket/frames.ts";
import { initialRingState, ringReducer, type Ring } from "../../lib/ring/ringReducer.ts";
import { PersonAvatar } from "../people/PersonAvatar.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useCall } from "../call/CallProvider.tsx";
import { useSettings } from "../../app/settings.ts";
import { playRingTone } from "./ringTone.ts";

const RING_REPEAT_MS = 4_000;
const EXPIRE_CHECK_MS = 5_000;

/** Listens for rings on any page and offers Join or Decline. Joining opens the device check, never the devices. */
export function RingCenter() {
  const self = useSelf();
  const socket = useRoomSocket();
  const call = useCall();
  const navigate = useNavigate();
  const [state, dispatch] = useReducer(ringReducer, initialRingState);

  const onFrame = useCallback(
    (frame: ServerFrame) => {
      if (frame.type === "ring") {
        dispatch({ type: "ring", selfId: self.id, ring: { roomId: frame.roomId, mode: frame.mode, authorId: frame.authorId, receivedAt: Date.now() } });
      } else if (frame.type === "callEnded") {
        dispatch({ type: "callEnded", roomId: frame.roomId });
      } else if (frame.type === "call") {
        dispatch({ type: "call", roomId: frame.roomId, participants: frame.participants, selfId: self.id });
      }
    },
    [self.id],
  );
  useSocketFrames(onFrame);

  // Opening or joining the room's call from anywhere answers its ring.
  const activeRoom = call.active?.roomId ?? null;
  const pendingRoom = call.pending?.roomId ?? null;
  useEffect(() => {
    if (activeRoom !== null) dispatch({ type: "answered", roomId: activeRoom });
    if (pendingRoom !== null) dispatch({ type: "answered", roomId: pendingRoom });
  }, [activeRoom, pendingRoom]);

  const ringing = state.rings.length > 0;
  const sounds = useSettings().notifications.sounds;
  useEffect(() => {
    if (!ringing) return;
    const expiry = window.setInterval(() => dispatch({ type: "expire", now: Date.now() }), EXPIRE_CHECK_MS);
    return () => window.clearInterval(expiry);
  }, [ringing]);
  useEffect(() => {
    if (!ringing || !sounds) return;
    playRingTone();
    const tone = window.setInterval(playRingTone, RING_REPEAT_MS);
    return () => window.clearInterval(tone);
  }, [ringing, sounds]);

  const join = (ring: Ring, roomName: string) => {
    dispatch({ type: "answered", roomId: ring.roomId });
    void navigate(`/rooms/${ring.roomId}`);
    call.openPreJoin({ roomId: ring.roomId, roomName, mode: ring.mode, intent: "join" });
  };
  const decline = (ring: Ring) => {
    dispatch({ type: "answered", roomId: ring.roomId });
    socket.send({ type: "declineRing", roomId: ring.roomId });
  };

  const newest = state.rings[0];
  return (
    <>
      <p className="sr-only" aria-live="assertive">
        {newest === undefined ? "" : <RingAnnouncement key={newest.roomId} ring={newest} />}
      </p>
      <section aria-label="Incoming calls" className="pointer-events-none fixed top-4 right-4 z-40 hidden w-[22rem] flex-col gap-3 md:flex">
        {state.rings.map((ring) => (
          <RingToast key={ring.roomId} ring={ring} onJoin={join} onDecline={decline} />
        ))}
      </section>
      {newest === undefined ? null : <RingSheet key={newest.roomId} ring={newest} onJoin={join} onDecline={decline} />}
    </>
  );
}

type RingViewProps = {
  readonly ring: Ring;
  readonly onJoin: (ring: Ring, roomName: string) => void;
  readonly onDecline: (ring: Ring) => void;
};

/** Room and caller names for a ring, read from the room the account is a member of. */
function useRingLabels(ring: Ring) {
  const room = useQuery({ queryKey: queryKeys.room(ring.roomId), queryFn: () => api.room(ring.roomId) });
  const caller = room.data?.members.find((member) => member.id === ring.authorId)?.displayName ?? "Someone";
  const roomName = room.data?.name ?? "a room";
  const kind = ring.mode === "video" ? "video" : "voice";
  return { caller, roomName, kind, memberCount: room.data?.members.length ?? null, direct: room.data?.direct ?? false };
}

function RingAnnouncement({ ring }: { readonly ring: Ring }) {
  const { caller, roomName, kind } = useRingLabels(ring);
  return <>{`Incoming ${kind} call from ${caller} in ${roomName}.`}</>;
}

function RingToast({ ring, onJoin, onDecline }: RingViewProps) {
  const { caller, roomName, kind } = useRingLabels(ring);
  const headingId = `ring-${ring.roomId}`;
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="pointer-events-auto flex animate-rise flex-col gap-3 rounded-card border border-accent/45 bg-panel/95 bg-linear-110 from-accent/30 to-coral/20 p-4 shadow-[var(--shadow-dock)] backdrop-blur-xl"
    >
      <div className="flex items-center gap-3">
        <span className="relative grid size-11 place-items-center">
          <span aria-hidden="true" className="absolute inset-0 rounded-full border-2 border-accent motion-safe:animate-ring-wave" />
          <PersonAvatar id={ring.authorId} name={caller} size={40} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={headingId} className="m-0 truncate font-sans text-[15px] font-semibold">
            {caller} is calling
          </h2>
          <p className="m-0 truncate text-[13px] text-fg-soft">
            {kind === "video" ? "Video" : "Voice"} call in {roomName}
          </p>
        </div>
      </div>
      <p className="m-0 text-xs text-muted">Your microphone stays off until you join.</p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onDecline(ring)}
          className="flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-chip bg-coral text-sm font-semibold text-on-coral hover:brightness-110"
        >
          <Icon name="leave" size={17} />
          Decline
        </button>
        <button
          type="button"
          onClick={() => onJoin(ring, roomName)}
          className="flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-chip bg-mint text-sm font-semibold text-on-mint hover:bg-mint-soft"
        >
          <Icon name={ring.mode === "video" ? "camera" : "mic"} size={17} />
          Join
        </button>
      </div>
    </div>
  );
}

/** The phone layout of a ring: a full screen sheet as in the Mobile artboard. */
function RingSheet({ ring, onJoin, onDecline }: RingViewProps) {
  const { caller, roomName, kind, memberCount, direct } = useRingLabels(ring);
  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={`Incoming ${kind} call`}
      className="fixed inset-0 z-50 flex animate-fade flex-col items-center gap-4 bg-ink bg-[radial-gradient(30rem_26rem_at_20%_10%,#3b1d8f_0%,transparent_65%),radial-gradient(28rem_24rem_at_90%_95%,#c2264f_0%,transparent_60%)] px-6 pt-[calc(56px+env(safe-area-inset-top))] pb-[calc(40px+env(safe-area-inset-bottom))] md:hidden"
    >
      <p className="m-0 text-[13px] tracking-[0.06em] text-fg-soft">Incoming {kind} call</p>
      <h2 className="m-0 text-center text-[30px] font-semibold">{roomName}</h2>
      <p className="m-0 text-sm text-muted">
        {direct ? "Direct room" : memberCount === null ? "Group room" : `Group room · ${memberCount} members`}
      </p>
      <div className="relative my-10 grid size-[168px] place-items-center">
        <span aria-hidden="true" className="absolute inset-0 rounded-full border-2 border-accent motion-safe:animate-ring-wave" />
        <span aria-hidden="true" className="absolute inset-0 rounded-full border-2 border-[#ff5a7a] motion-safe:animate-ring-wave [animation-delay:.8s]" />
        <PersonAvatar id={ring.authorId} name={caller} size={150} showPresence={false} />
      </div>
      <p className="m-0 max-w-[28ch] text-center text-[15px] leading-normal text-fg-soft">
        {caller} started a {kind} call. Your microphone stays off until you join.
      </p>
      <div className="mt-auto flex gap-14">
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            aria-label="Decline"
            onClick={() => onDecline(ring)}
            className="grid size-[60px] cursor-pointer place-items-center rounded-full bg-coral text-on-coral"
          >
            <Icon name="leave" size={24} />
          </button>
          <span className="text-[13px] text-fg-soft" aria-hidden="true">
            Decline
          </span>
        </div>
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            aria-label="Join call"
            onClick={() => onJoin(ring, roomName)}
            className="grid size-[60px] cursor-pointer place-items-center rounded-full bg-mint text-on-mint"
          >
            <Icon name="mic" size={24} />
          </button>
          <span className="text-[13px] text-fg-soft" aria-hidden="true">
            Join
          </span>
        </div>
      </div>
    </div>
  );
}
