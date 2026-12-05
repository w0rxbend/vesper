import { useAudioPlayback, useConnectionState, useRoomContext } from "@livekit/components-react";
import { ConnectionState } from "livekit-client";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useCall } from "./CallProvider.tsx";
import type { CallInRoom } from "./callState.ts";

/** Connecting, reconnecting, and dropped states of this tab's call, announced to screen readers. */
export function ConnectionBanner({ call }: { readonly call: CallInRoom }) {
  const { retry, leave } = useCall();
  const connection = useConnectionState(useRoomContext());
  if (call.phase === "lost") {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[18px] border border-coral/40 bg-coral/14 px-4 py-3 text-sm">
        <Icon name="alert" size={18} className="text-coral-soft" />
        <span className="min-w-0 flex-1 text-fg">{call.reason}</span>
        <Button size="sm" tone="pearl" icon="refresh" onClick={() => void retry()}>
          Rejoin
        </Button>
        <Button size="sm" tone="quiet" onClick={() => void leave()}>
          Dismiss
        </Button>
      </div>
    );
  }
  const message = statusMessage(call, connection);
  return (
    <p role="status" aria-live="polite" className={cx("m-0 text-sm", message === null && "sr-only")}>
      {message === null ? "Connected to the call." : (
        <span className="inline-flex items-center gap-2 rounded-full border border-amber/30 bg-amber/12 px-3 py-1.5 text-amber-soft">
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-amber motion-reduce:animate-none" />
          {message}
        </span>
      )}
    </p>
  );
}

function statusMessage(call: Exclude<CallInRoom, { phase: "lost" }>, connection: ConnectionState): string | null {
  if (call.phase === "fetching") return "Joining the call…";
  switch (connection) {
    case ConnectionState.Connecting:
      return "Connecting to the call…";
    case ConnectionState.Reconnecting:
    case ConnectionState.SignalReconnecting:
      return "Connection lost. Reconnecting, your call will resume on its own.";
    case ConnectionState.Disconnected:
      return call.connectedAt === null ? "Connecting to the call…" : "Disconnected.";
    case ConnectionState.Connected:
      return null;
  }
}

/** Browsers block audio until the page gets a click; this button is that click. */
export function AudioUnlock() {
  const { canPlayAudio, startAudio } = useAudioPlayback(useRoomContext());
  if (canPlayAudio) return null;
  return (
    <Button tone="pearl" size="sm" icon="speaker" onClick={() => void startAudio()}>
      Turn on call audio
    </Button>
  );
}
