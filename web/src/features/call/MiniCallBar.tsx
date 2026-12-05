import { RoomContext, useTrackToggle } from "@livekit/components-react";
import { Track, type Room } from "livekit-client";
import { Link, useMatch } from "react-router";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useSettings } from "../../app/settings.ts";
import { audioCapture } from "./devices.ts";
import { useCall } from "./CallProvider.tsx";
import { AudioUnlock } from "./CallStatus.tsx";
import { useCallClock } from "./useCallClock.ts";

/** Keeps the running call in reach while the person reads another page. */
export function MiniCallBar({ room }: { readonly room: Room }) {
  const call = useCall();
  const state = call.active;
  const roomMatch = useMatch("/rooms/:roomId");
  if (state === null || roomMatch?.params.roomId === state.roomId) return null;
  return (
    <RoomContext value={room}>
      <aside
        aria-label="Current call"
        className="fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-xl animate-rise items-center gap-2 rounded-[20px] border border-line bg-dock p-2 ps-4 shadow-[var(--shadow-dock)] backdrop-blur-xl md:bottom-6"
      >
        <span aria-hidden="true" className={cx("size-2.5 shrink-0 rounded-full", state.phase === "live" ? "bg-coral shadow-[0_0_0_5px_rgb(255_77_109/0.2)]" : "bg-amber")} />
        <Link to={`/rooms/${state.roomId}`} className="min-w-0 flex-1 text-sm text-fg no-underline hover:text-white">
          <span className="block truncate font-semibold">{state.roomName}</span>
          <span className="block truncate text-xs text-muted">
            {state.phase === "lost" ? "Disconnected. Open the room to rejoin." : <LiveLine connectedAt={state.connectedAt} mode={state.mode} />}
          </span>
        </Link>
        <AudioUnlock />
        {state.phase === "live" ? <MicButton /> : null}
        <button
          type="button"
          onClick={() => void call.leave()}
          aria-label="Leave call"
          title="Leave call"
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-control bg-coral text-on-coral hover:bg-[#ff6682]"
        >
          <Icon name="leave" />
        </button>
      </aside>
    </RoomContext>
  );
}

function LiveLine({ connectedAt, mode }: { readonly connectedAt: number | null; readonly mode: string }) {
  const clock = useCallClock(connectedAt);
  return <>{clock === null ? `Connecting to the ${mode} call…` : `${mode === "video" ? "Video" : "Voice"} call · ${clock}`}</>;
}

function MicButton() {
  const call = useCall();
  const calls = useSettings().calls;
  const mic = useTrackToggle({
    source: Track.Source.Microphone,
    captureOptions: audioCapture(calls),
    onDeviceError: (error) => call.reportDeviceError(error, "audioinput"),
  });
  return (
    <button
      type="button"
      aria-label="Mute microphone"
      aria-pressed={!mic.enabled}
      title={mic.enabled ? "Microphone is on" : "Microphone is off"}
      disabled={mic.pending}
      onClick={() => void mic.toggle()}
      className={cx(
        "grid size-11 shrink-0 cursor-pointer place-items-center rounded-control border transition-colors",
        mic.enabled ? "border-white/10 bg-white/6 text-fg hover:bg-white/14" : "border-transparent bg-pearl text-on-pearl",
      )}
    >
      <Icon name="mic" struck={!mic.enabled} />
    </button>
  );
}
