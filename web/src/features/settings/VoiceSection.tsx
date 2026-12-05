import { useEffect, useId, useRef, useState } from "react";
import { useSettings, useUpdateSettings } from "../../app/settings.ts";
import type { Settings } from "../../lib/settings/schema.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { ErrorNote } from "../../ui/Notice.tsx";
import { audioCapture, deviceErrorMessage, deviceLabel, readDevicePreference, saveDevicePreference, useDeviceList, type DeviceKind, type DevicePreference } from "../call/devices.ts";
import { SettingsSection, SwitchRow } from "./controls.tsx";

type Calls = Settings["calls"];

const CAN_PICK_SPEAKER = typeof AudioContext !== "undefined" && "setSinkId" in AudioContext.prototype;
const METER_BARS = 20;

/**
 * Microphone, speaker, and camera for calls, with a microphone test and a speaker test. Device
 * choices stay in this browser (they are per machine); processing and join defaults are account
 * settings. Nothing is captured until "Test microphone" is pressed.
 */
export function VoiceSection() {
  const calls = useSettings().calls;
  const update = useUpdateSettings();
  const set = (change: Partial<Calls>) => update({ calls: change });
  const [devices, setDevices] = useState<DevicePreference>(readDevicePreference);
  const choose = (change: Partial<DevicePreference>) => {
    const next = { ...devices, ...change };
    setDevices(next);
    saveDevicePreference(next);
  };
  const mic = useMicTest(devices.micId, audioCapture(calls));

  return (
    <div className="flex flex-col gap-5">
      <SettingsSection title="Devices" description="Saved on this device only. You can still switch devices during a call.">
        <DeviceSelect kind="audioinput" label="Microphone" value={devices.micId} onChange={(micId) => choose({ micId })} refreshKey={mic.running} />
        <div className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-wash px-4 py-3">
          <Button size="sm" tone={mic.running ? "pearl" : "ghost"} icon="mic" onClick={mic.running ? mic.stop : () => void mic.start()} aria-pressed={mic.running}>
            {mic.running ? "Stop test" : "Test microphone"}
          </Button>
          <LevelMeter level={mic.level} running={mic.running} />
        </div>
        {mic.error === null ? null : <ErrorNote>{mic.error}</ErrorNote>}
        {CAN_PICK_SPEAKER ? (
          <DeviceSelect kind="audiooutput" label="Speaker" value={devices.speakerId} onChange={(speakerId) => choose({ speakerId })} refreshKey={mic.running} />
        ) : null}
        <SpeakerTest sinkId={devices.speakerId} />
        <DeviceSelect kind="videoinput" label="Camera" value={devices.cameraId} onChange={(cameraId) => choose({ cameraId })} refreshKey={mic.running} />
      </SettingsSection>
      <SettingsSection title="Voice processing" description="Applies to the microphone the next time it turns on.">
        <SwitchRow label="Noise suppression" description="Filters steady background noise such as fans." checked={calls.noiseSuppression} onChange={(noiseSuppression) => set({ noiseSuppression })} />
        <SwitchRow label="Echo cancellation" description="Stops others hearing themselves through your speakers." checked={calls.echoCancellation} onChange={(echoCancellation) => set({ echoCancellation })} />
        <SwitchRow label="Automatic gain" description="Evens out how loud you sound." checked={calls.autoGainControl} onChange={(autoGainControl) => set({ autoGainControl })} />
      </SettingsSection>
      <SettingsSection
        title="Quick calls"
        description="For calls started in one click from Favorites. The device check before other calls always starts with everything off."
      >
        <SwitchRow label="Join muted" description="Your microphone stays off until you unmute." checked={calls.joinMuted} onChange={(joinMuted) => set({ joinMuted })} />
        <SwitchRow label="Join with camera off" description="Video calls start with your camera off." checked={calls.joinCameraOff} onChange={(joinCameraOff) => set({ joinCameraOff })} />
      </SettingsSection>
    </div>
  );
}

type DeviceSelectProps = {
  readonly kind: DeviceKind;
  readonly label: string;
  readonly value: string;
  readonly onChange: (deviceId: string) => void;
  readonly refreshKey: unknown;
};

function DeviceSelect({ kind, label, value, onChange, refreshKey }: DeviceSelectProps) {
  const devices = useDeviceList(kind, refreshKey);
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-fg">
        {label}
      </label>
      <select
        id={id}
        value={devices.some((device) => device.deviceId === value) ? value : ""}
        onChange={(event) => onChange(event.target.value)}
        className="h-11 w-full min-w-0 cursor-pointer rounded-control border border-field-border bg-panel px-3 text-sm text-fg"
      >
        <option value="">System default</option>
        {devices.map((device, index) => (
          <option key={device.deviceId} value={device.deviceId}>
            {deviceLabel(device, index, kind)}
          </option>
        ))}
      </select>
    </div>
  );
}

function LevelMeter({ level, running }: { readonly level: number; readonly running: boolean }) {
  const lit = running ? Math.min(METER_BARS, Math.round(Math.sqrt(level) * METER_BARS * 1.6)) : 0;
  return (
    <div role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={METER_BARS} aria-valuenow={lit} className="flex h-6 flex-1 items-end gap-[3px]">
      {Array.from({ length: METER_BARS }, (_, index) => (
        <span
          key={index}
          className={cx("min-w-1 flex-1 rounded-full transition-[background-color] duration-75", index < lit ? (index > METER_BARS * 0.8 ? "bg-amber" : "bg-mint") : "bg-wash-hover")}
          style={{ height: `${30 + (index / METER_BARS) * 70}%` }}
        />
      ))}
      {running ? null : <span className="ms-2 self-center text-xs whitespace-nowrap text-muted">Off</span>}
    </div>
  );
}

type MicTest = { readonly running: boolean; readonly level: number; readonly error: string | null; readonly start: () => Promise<void>; readonly stop: () => void };

/** Captures the chosen microphone and measures its level with Web Audio, until stopped or unmounted. */
function useMicTest(deviceId: string, capture: ReturnType<typeof audioCapture>): MicTest {
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const session = useRef<{ stream: MediaStream; context: AudioContext; frame: number } | null>(null);

  const stop = () => {
    const current = session.current;
    session.current = null;
    if (current !== null) {
      cancelAnimationFrame(current.frame);
      for (const track of current.stream.getTracks()) track.stop();
      void current.context.close();
    }
    setRunning(false);
    setLevel(0);
  };

  const start = async () => {
    stop();
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...capture, ...(deviceId === "" ? {} : { deviceId: { exact: deviceId } }) } });
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const tick = () => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        setLevel(Math.sqrt(sum / samples.length));
        if (session.current !== null) session.current.frame = requestAnimationFrame(tick);
      };
      session.current = { stream, context, frame: requestAnimationFrame(tick) };
      setRunning(true);
    } catch (caught) {
      setError(deviceErrorMessage(caught, "audioinput"));
    }
  };

  // A different microphone or processing while testing: restart on the new one.
  const restartKey = `${deviceId}|${capture.echoCancellation}|${capture.noiseSuppression}|${capture.autoGainControl}`;
  const startRef = useRef(start);
  useEffect(() => {
    startRef.current = start;
  });
  useEffect(() => {
    if (session.current !== null) void startRef.current();
  }, [restartKey]);
  useEffect(() => () => stop(), []);

  return { running, level, error, start, stop };
}

/** Plays a short two-note tone on the chosen speaker. */
function SpeakerTest({ sinkId }: { readonly sinkId: string }) {
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const play = async () => {
    if (typeof AudioContext === "undefined") return;
    setError(null);
    setPlaying(true);
    const context = new AudioContext();
    try {
      if (sinkId !== "" && CAN_PICK_SPEAKER) await (context as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(sinkId);
      const start = context.currentTime + 0.05;
      [523.25, 659.25, 783.99].forEach((frequency, index) => {
        const at = start + index * 0.22;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.12, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.36);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(at);
        oscillator.stop(at + 0.4);
      });
      await new Promise((resolve) => setTimeout(resolve, 900));
    } catch (caught) {
      if (!(caught instanceof Error)) throw caught;
      setError(`The test sound could not play on that speaker. ${caught.message}`);
    } finally {
      void context.close();
      setPlaying(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Button size="sm" tone="ghost" icon="speaker" busy={playing} onClick={() => void play()} className="self-start">
        Play test sound
      </Button>
      {error === null ? null : <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
