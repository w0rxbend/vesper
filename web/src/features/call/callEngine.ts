import { DisconnectReason, Room, RoomEvent, VideoPresets, type AudioCaptureOptions } from "livekit-client";
import type { CallTicket, LiveMode } from "../../lib/api/schemas.ts";
import type { DeviceChoices } from "./callState.ts";

// This module and the call UI are the only code that imports livekit-client at runtime. They load
// on demand (see lazyCall.tsx), so pages without a call do not download or parse LiveKit.

export const AUDIO_CAPTURE: AudioCaptureOptions = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

const ENDED_REASONS: Partial<Record<DisconnectReason, string>> = {
  [DisconnectReason.ROOM_DELETED]: "The call ended.",
  [DisconnectReason.DUPLICATE_IDENTITY]: "You joined this call from another tab, so this tab left it.",
  [DisconnectReason.PARTICIPANT_REMOVED]: "You were removed from the call.",
};

export type CallRoomEvents = {
  /**
   * The connection dropped without this tab asking for it. `endedMessage` is set when the call is
   * over for good and null when a rejoin may work.
   */
  readonly dropped: (endedMessage: string | null) => void;
  readonly deviceFailed: (error: unknown, kind: "audioinput" | "videoinput") => void;
};

/** The one LiveKit room of this tab. It is reused for every call; only its connection changes. */
export function createCallRoom(events: CallRoomEvents): Room {
  const room = new Room({
    adaptiveStream: true,
    dynacast: true,
    audioCaptureDefaults: AUDIO_CAPTURE,
    videoCaptureDefaults: { resolution: VideoPresets.h720.resolution },
    publishDefaults: { simulcast: true, red: true, dtx: true },
    disconnectOnPageLeave: true,
  });
  if (import.meta.env.DEV) {
    // The end-to-end tests in web/e2e read the LiveKit room from here. Vite drops this block from
    // production builds, so a deployed page never exposes the room on window.
    (window as Window & { __vesperRoom?: Room }).__vesperRoom = room;
  }
  room.on(RoomEvent.Disconnected, (reason) => {
    if (reason === DisconnectReason.CLIENT_INITIATED) return;
    events.dropped((reason === undefined ? undefined : ENDED_REASONS[reason]) ?? null);
  });
  room.on(RoomEvent.MediaDevicesError, (error, kind) => {
    events.deviceFailed(error, kind === "videoinput" ? "videoinput" : "audioinput");
  });
  return room;
}

export async function connectCallRoom(room: Room, ticket: CallTicket): Promise<void> {
  await room.connect(ticket.url, ticket.token);
}

/**
 * Turns on exactly the devices the person switched on before joining. `capture` is the
 * microphone processing from the settings; it also becomes the room's default for a microphone
 * turned on later in the call.
 */
export async function publishChosenDevices(
  room: Room,
  mode: LiveMode,
  choices: DeviceChoices,
  report: CallRoomEvents["deviceFailed"],
  capture: AudioCaptureOptions = AUDIO_CAPTURE,
): Promise<void> {
  const participant = room.localParticipant;
  room.options.audioCaptureDefaults = { ...room.options.audioCaptureDefaults, ...capture };
  if (choices.micOn) {
    await participant
      .setMicrophoneEnabled(true, { ...capture, ...(choices.micId === "" ? {} : { deviceId: choices.micId }) })
      .catch((error: unknown) => report(error, "audioinput"));
  }
  if (choices.cameraOn && mode === "video") {
    await participant
      .setCameraEnabled(true, choices.cameraId === "" ? {} : { deviceId: choices.cameraId })
      .catch((error: unknown) => report(error, "videoinput"));
  }
}
