import { RoomAudioRenderer, RoomContext } from "@livekit/components-react";
import type { Room } from "livekit-client";

/** Plays everyone's audio on every page while this tab is in a call. */
export function CallAudio({ room }: { readonly room: Room }) {
  return (
    <RoomContext value={room}>
      <RoomAudioRenderer />
    </RoomContext>
  );
}
