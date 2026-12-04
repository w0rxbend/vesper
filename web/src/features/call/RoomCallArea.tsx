import { RoomContext, useTracks } from "@livekit/components-react";
import { Track, type Room } from "livekit-client";
import { useEffect } from "react";
import type { PublicAccount } from "../../lib/api/schemas.ts";
import { CallStage, type StageLayout } from "./CallStage.tsx";
import type { CallInRoom } from "./callState.ts";
import { AudioUnlock, ConnectionBanner } from "./CallStatus.tsx";
import { ControlDock } from "./ControlDock.tsx";

type RoomCallAreaProps = {
  readonly room: Room;
  readonly call: CallInRoom;
  readonly layout: StageLayout;
  readonly members: readonly PublicAccount[];
  readonly onOpenLog: (() => void) | undefined;
  /** Reports whether anyone shares a screen, so the page can pick the default layout. */
  readonly onScreenShared: (shared: boolean) => void;
};

/** The call part of a room page: connection status, the stage, and the control dock. */
export function RoomCallArea({ room, call, layout, members, onOpenLog, onScreenShared }: RoomCallAreaProps) {
  const live = call.phase === "live";
  return (
    <RoomContext value={room}>
      <div className="flex flex-wrap items-center gap-3">
        <ConnectionBanner call={call} />
        <AudioUnlock />
      </div>
      {live ? <ScreenShareWatcher onChange={onScreenShared} /> : null}
      {live ? <CallStage layout={layout} members={members} /> : <div className="flex-1" />}
      {live ? <ControlDock mode={call.mode} onOpenLog={onOpenLog} /> : null}
    </RoomContext>
  );
}

// Only track publish and unpublish matter here. The default would also re-render on every
// speaker, mute, and connection-quality event, several times a second during a conversation.
const SCREEN_SHARE_ONLY = [Track.Source.ScreenShare];
const NO_EXTRA_EVENTS = { updateOnlyOn: [] };

function ScreenShareWatcher({ onChange }: { readonly onChange: (shared: boolean) => void }) {
  const shared = useTracks(SCREEN_SHARE_ONLY, NO_EXTRA_EVENTS).length > 0;
  useEffect(() => {
    onChange(shared);
    return () => onChange(false);
  }, [onChange, shared]);
  return null;
}
