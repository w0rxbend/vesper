import { useLocalParticipant, useMediaDeviceSelect, useRoomContext } from "@livekit/components-react";
import { Track, type LocalAudioTrack } from "livekit-client";
import { useCallback, useId } from "react";
import type { LiveMode } from "../../lib/api/schemas.ts";
import { Dialog } from "../../ui/Dialog.tsx";
import { useCall } from "./CallProvider.tsx";
import { deviceLabel, saveDevicePreference, readDevicePreference, type DeviceKind } from "./devices.ts";
import { LevelMeter } from "./PreJoinDialog.tsx";

type SettingsProps = {
  readonly open: boolean;
  readonly mode: LiveMode;
  readonly onClose: () => void;
};

const CAN_PICK_SPEAKER = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

/** Switch microphone, camera, and speaker during the call without leaving it. */
export function DeviceSettingsDialog({ open, mode, onClose }: SettingsProps) {
  const { microphoneTrack } = useLocalParticipant();
  const micTrack = microphoneTrack?.source === Track.Source.Microphone ? (microphoneTrack.track as LocalAudioTrack | undefined) : undefined;
  return (
    <Dialog open={open} title="Audio and video" description="Changes apply right away for this call." onClose={onClose}>
      <div className="flex flex-col gap-4">
        <DeviceSelect kind="audioinput" label="Microphone" />
        <div className="flex items-center gap-3 rounded-control border border-line bg-wash px-3 py-2.5">
          <span className="text-xs font-medium text-muted">Input level</span>
          <LevelMeter track={micTrack ?? null} />
        </div>
        {mode === "video" ? <DeviceSelect kind="videoinput" label="Camera" /> : null}
        {CAN_PICK_SPEAKER ? <DeviceSelect kind="audiooutput" label="Speaker" /> : null}
      </div>
    </Dialog>
  );
}

function DeviceSelect({ kind, label }: { readonly kind: DeviceKind; readonly label: string }) {
  const { reportDeviceError } = useCall();
  // LiveKit rebuilds the device list, and empties it, whenever onError changes identity. An
  // inline handler did that on every render, so the list never filled during a call.
  const onError = useCallback(
    (error: Error) => reportDeviceError(error, kind === "videoinput" ? "videoinput" : "audioinput"),
    [reportDeviceError, kind],
  );
  const { devices, activeDeviceId, setActiveMediaDevice } = useMediaDeviceSelect({ kind, room: useRoomContext(), onError });
  const selectId = useId();
  const choose = (deviceId: string) => {
    void setActiveMediaDevice(deviceId).then(() => remember(kind, deviceId));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={selectId} className="text-[13px] font-medium text-fg-soft">
        {label}
      </label>
      <select
        id={selectId}
        value={activeDeviceId}
        onChange={(event) => choose(event.target.value)}
        className="h-11 w-full min-w-0 cursor-pointer rounded-control border border-field-border bg-panel px-3 text-sm text-fg"
      >
        {devices.length === 0 ? <option value="">No {label.toLowerCase()} found</option> : null}
        {devices.map((device, index) => (
          <option key={device.deviceId} value={device.deviceId}>
            {deviceLabel(device, index, kind)}
          </option>
        ))}
      </select>
    </div>
  );
}

function remember(kind: DeviceKind, deviceId: string): void {
  const current = readDevicePreference();
  if (kind === "audioinput") saveDevicePreference({ ...current, micId: deviceId });
  if (kind === "videoinput") saveDevicePreference({ ...current, cameraId: deviceId });
  if (kind === "audiooutput") saveDevicePreference({ ...current, speakerId: deviceId });
}
