import { useTrackVolume } from "@livekit/components-react";
import { createLocalAudioTrack, createLocalVideoTrack, VideoPresets, type LocalAudioTrack, type LocalVideoTrack } from "livekit-client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog } from "../../ui/Dialog.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { useCall } from "./CallProvider.tsx";
import type { DeviceChoices } from "./callState.ts";
import { useSettings } from "../../app/settings.ts";
import { audioCapture, deviceErrorMessage, deviceLabel, readDevicePreference, useDeviceList, type DeviceKind } from "./devices.ts";

/** The device check before a call. Nothing is captured until the person presses a toggle. */
export function PreJoinDialog() {
  const call = useCall();
  const state = call.pending;
  return (
    <Dialog
      open={state !== null}
      title={state === null ? "Call" : `${state.intent === "start" ? "Start" : "Join"} the ${state.mode} call`}
      description={state === null ? undefined : `${state.roomName}. Your microphone and camera stay off until you turn them on.`}
      onClose={call.cancelPreJoin}
      locked={state?.phase === "fetching"}
      className="w-[min(100%-2rem,34rem)]"
    >
      {state === null ? null : <PreJoinBody key={`${state.roomId}-${state.mode}`} />}
    </Dialog>
  );
}

function PreJoinBody() {
  const call = useCall();
  const state = call.pending;
  const preference = useState(readDevicePreference)[0];
  const [micId, setMicId] = useState(preference.micId);
  const [cameraId, setCameraId] = useState(preference.cameraId);
  const capture = audioCapture(useSettings().calls);
  const microphone = usePreviewTrack("audioinput", micId, capture);
  const camera = usePreviewTrack("videoinput", cameraId, capture);
  if (state === null) return null;
  const video = state.mode === "video";
  const fetching = state.phase === "fetching";
  // A device still starting would be reported as off and then left capturing; wait for it.
  const starting = microphone.starting || camera.starting;

  const submit = () => {
    if (starting) return;
    const choices: DeviceChoices = { micOn: microphone.track !== null, cameraOn: video && camera.track !== null, micId, cameraId };
    microphone.stop();
    camera.stop();
    void call.join(choices);
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {video ? <CameraPreview track={camera.track} /> : null}
      <DeviceRow
        kind="audioinput"
        label="Microphone"
        on={microphone.track !== null}
        busy={microphone.starting}
        onToggle={microphone.toggle}
        deviceId={micId}
        onDevice={setMicId}
        refreshKey={microphone.track}
      >
        <LevelMeter track={microphone.track} />
      </DeviceRow>
      {video ? (
        <DeviceRow
          kind="videoinput"
          label="Camera"
          on={camera.track !== null}
          busy={camera.starting}
          onToggle={camera.toggle}
          deviceId={cameraId}
          onDevice={setCameraId}
          refreshKey={camera.track}
        />
      ) : null}
      {microphone.error === null ? null : <ErrorNote>{microphone.error}</ErrorNote>}
      {camera.error === null ? null : <ErrorNote>{camera.error}</ErrorNote>}
      {state.phase === "prejoin" && state.error !== null ? <ErrorNote>{state.error}</ErrorNote> : null}
      <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
        <Button tone="quiet" onClick={call.cancelPreJoin} disabled={fetching}>
          Cancel
        </Button>
        <Button tone="primary" type="submit" busy={fetching} disabled={starting} icon="phone">
          {state.intent === "start" ? "Start call" : "Join call"}
        </Button>
      </div>
    </form>
  );
}

type DeviceRowProps = {
  readonly kind: DeviceKind;
  readonly label: string;
  readonly on: boolean;
  readonly busy: boolean;
  readonly onToggle: () => void;
  readonly deviceId: string;
  readonly onDevice: (deviceId: string) => void;
  readonly refreshKey: unknown;
  readonly children?: ReactNode;
};

function DeviceRow({ kind, label, on, busy, onToggle, deviceId, onDevice, refreshKey, children }: DeviceRowProps) {
  const devices = useDeviceList(kind, refreshKey);
  const selectId = useId();
  return (
    <div className="flex flex-col gap-2.5 rounded-[18px] border border-line bg-wash p-3.5">
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-pressed={on}
          onClick={onToggle}
          disabled={busy}
          className={cx(
            "flex h-11 cursor-pointer items-center gap-2 rounded-control px-3.5 text-sm font-semibold transition-colors disabled:opacity-60",
            on ? "bg-pearl text-on-pearl" : "border border-line-strong bg-wash-strong text-fg hover:bg-wash-hover",
          )}
        >
          <Icon name={kind === "audioinput" ? "mic" : "camera"} size={18} struck={!on} />
          {on ? `${label} on` : `Turn ${label.toLowerCase()} on`}
        </button>
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {devices.length > 1 || (devices.length === 1 && on) ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={selectId} className="text-xs font-medium text-muted">
            {label} device
          </label>
          <select
            id={selectId}
            value={deviceId}
            onChange={(event) => onDevice(event.target.value)}
            className="h-10 w-full min-w-0 cursor-pointer rounded-chip border border-field-border bg-panel px-2.5 text-sm text-fg"
          >
            <option value="">System default</option>
            {devices.map((device, index) => (
              <option key={device.deviceId} value={device.deviceId}>
                {deviceLabel(device, index, kind)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
    </div>
  );
}

const METER_BARS = 14;

/** A live input level so the person can see the microphone hears them before joining. */
export function LevelMeter({ track }: { readonly track: LocalAudioTrack | null }) {
  const level = useTrackVolume(track ?? undefined);
  const lit = track === null ? 0 : Math.min(METER_BARS, Math.round(Math.sqrt(level) * METER_BARS * 1.4));
  return (
    <div
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={METER_BARS}
      aria-valuenow={lit}
      className="flex h-6 items-end gap-[3px]"
    >
      {Array.from({ length: METER_BARS }, (_, index) => (
        <span
          key={index}
          className={cx(
            "w-1.5 rounded-full transition-[background-color,height] duration-75",
            index < lit ? "bg-mint" : "bg-wash-hover",
          )}
          style={{ height: `${30 + (index / METER_BARS) * 70}%` }}
        />
      ))}
      {track === null ? <span className="ms-2 self-center text-xs text-muted">Off</span> : null}
    </div>
  );
}

function CameraPreview({ track }: { readonly track: LocalVideoTrack | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (track === null || element === null) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return (
    <div className="relative aspect-video max-h-[30dvh] w-full overflow-hidden rounded-[20px] border border-line bg-[linear-gradient(140deg,#1c2a6b,#3b1d8f_55%,#6b1f5a)]">
      {track === null ? (
        <div className="absolute inset-0 grid place-items-center text-sm text-fg-soft">
          <span className="flex items-center gap-2">
            <Icon name="camera" struck size={18} />
            Camera is off
          </span>
        </div>
      ) : (
        <video ref={ref} muted playsInline aria-label="Your camera preview" className="size-full -scale-x-100 object-cover" />
      )}
    </div>
  );
}

type PreviewTrack<T> = {
  readonly track: T | null;
  readonly starting: boolean;
  readonly error: string | null;
  readonly toggle: () => void;
  readonly stop: () => void;
};

type Capture = ReturnType<typeof audioCapture>;

function usePreviewTrack(kind: "audioinput", deviceId: string, capture: Capture): PreviewTrack<LocalAudioTrack>;
function usePreviewTrack(kind: "videoinput", deviceId: string, capture: Capture): PreviewTrack<LocalVideoTrack>;
function usePreviewTrack(kind: "audioinput" | "videoinput", deviceId: string, capture: Capture): PreviewTrack<LocalAudioTrack | LocalVideoTrack> {
  const [track, setTrack] = useState<LocalAudioTrack | LocalVideoTrack | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Handlers and the unmount cleanup need the running track without re-subscribing.
  const trackRef = useRef(track);
  trackRef.current = track;
  // Bumped by every start, stop, and unmount. A track that finishes starting under an older
  // generation is no longer wanted, so it is stopped at once instead of holding the device.
  const generation = useRef(0);

  // Release the device when the dialog closes.
  useEffect(
    () => () => {
      generation.current += 1;
      trackRef.current?.stop();
    },
    [],
  );

  // Follow a device change while the preview runs.
  useEffect(() => {
    const running = trackRef.current;
    if (running === null) return;
    void running.setDeviceId(deviceId === "" ? "default" : deviceId).catch((caught: unknown) => setError(deviceErrorMessage(caught, kind)));
  }, [deviceId, kind]);

  const stop = () => {
    generation.current += 1;
    trackRef.current?.stop();
    setTrack(null);
    setStarting(false);
  };

  const start = async () => {
    const started = ++generation.current;
    setStarting(true);
    setError(null);
    const device = deviceId === "" ? {} : { deviceId };
    try {
      const created =
        kind === "audioinput"
          ? await createLocalAudioTrack({ ...capture, ...device })
          : await createLocalVideoTrack({ ...device, resolution: VideoPresets.h720.resolution });
      if (started !== generation.current) {
        created.stop();
        return;
      }
      setTrack(created);
    } catch (caught) {
      if (started === generation.current) setError(deviceErrorMessage(caught, kind));
    } finally {
      if (started === generation.current) setStarting(false);
    }
  };

  return {
    track,
    starting,
    error,
    stop,
    toggle: () => {
      if (trackRef.current === null) void start();
      else stop();
    },
  };
}
