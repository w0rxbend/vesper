import { useTrackToggle } from "@livekit/components-react";
import { Track } from "livekit-client";
import { useState } from "react";
import type { LiveMode } from "../../lib/api/schemas.ts";
import { cx } from "../../ui/cx.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { useSettings } from "../../app/settings.ts";
import { audioCapture } from "./devices.ts";
import { useCall } from "./CallProvider.tsx";
import { DeviceSettingsDialog } from "./DeviceSettingsDialog.tsx";

type DockProps = {
  readonly mode: LiveMode;
  /** Shown on narrow screens, where the room log is a sheet over the stage. */
  readonly onOpenLog?: (() => void) | undefined;
};

/** Microphone, camera, screen share, devices, and leave. Every device starts only on a press here. */
export function ControlDock({ mode, onOpenLog }: DockProps) {
  const call = useCall();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const calls = useSettings().calls;
  const mic = useTrackToggle({
    source: Track.Source.Microphone,
    captureOptions: audioCapture(calls),
    onDeviceError: (error) => call.reportDeviceError(error, "audioinput"),
  });
  const camera = useTrackToggle({
    source: Track.Source.Camera,
    onDeviceError: (error) => call.reportDeviceError(error, "videoinput"),
  });
  const screen = useTrackToggle({
    source: Track.Source.ScreenShare,
    captureOptions: { audio: true, selfBrowserSurface: "exclude", surfaceSwitching: "include" },
    onDeviceError: (error) => call.reportDeviceError(error, "videoinput"),
  });
  const canShareScreen = typeof navigator.mediaDevices?.getDisplayMedia === "function";

  return (
    <>
    <div
      role="toolbar"
      aria-label="Call controls"
      className="flex max-w-full items-center gap-2 self-center rounded-tile border border-line bg-dock p-2 shadow-[var(--shadow-dock)] backdrop-blur-xl sm:gap-2.5 sm:p-2.5"
    >
      {/* Only the toggles scroll on a narrow phone; Leave always stays in view. */}
      <div className="flex min-w-0 items-center gap-2 overflow-x-auto sm:gap-2.5">
      <DockToggle
        icon="mic"
        label="Mute microphone"
        pressed={!mic.enabled}
        busy={mic.pending}
        onPress={() => void mic.toggle()}
        hint={mic.enabled ? "Microphone is on" : "Microphone is off"}
      />
      {/* A voice call starts with cameras off, but anyone may still turn theirs on mid-call. */}
      <DockToggle
        icon="camera"
        label="Turn camera off"
        pressed={!camera.enabled}
        busy={camera.pending}
        onPress={() => void camera.toggle()}
        hint={camera.enabled ? "Camera is on" : "Camera is off"}
      />
      {canShareScreen ? (
        <DockToggle
          icon="screen"
          label="Share screen"
          pressed={screen.enabled}
          busy={screen.pending}
          onPress={() => void screen.toggle()}
          hint={screen.enabled ? "You are sharing your screen" : "Share your screen"}
          strikeWhenPressed={false}
        />
      ) : null}
      <DockButton icon="sliders" label="Audio and video devices" onPress={() => setSettingsOpen(true)} />
      {onOpenLog === undefined ? null : <DockButton icon="rooms" label="Open room log" onPress={onOpenLog} className="lg:hidden" />}
      </div>
      <span aria-hidden="true" className="mx-0.5 h-8 w-px shrink-0 bg-white/10" />
      <button
        type="button"
        onClick={() => void call.leave()}
        className="flex h-[52px] shrink-0 cursor-pointer items-center gap-2.5 rounded-dock-button bg-coral px-4 text-[15px] font-semibold text-on-coral transition-colors hover:bg-[#ff6682] sm:px-5"
      >
        <Icon name="leave" size={20} />
        <span className="sr-only sm:not-sr-only">Leave</span>
      </button>
    </div>
    <DeviceSettingsDialog open={settingsOpen} mode={mode} onClose={() => setSettingsOpen(false)} />
    </>
  );
}

type DockToggleProps = {
  readonly icon: IconName;
  readonly label: string;
  readonly pressed: boolean;
  readonly busy: boolean;
  readonly onPress: () => void;
  readonly hint: string;
  readonly strikeWhenPressed?: boolean;
};

function DockToggle({ icon, label, pressed, busy, onPress, hint, strikeWhenPressed = true }: DockToggleProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={hint}
      disabled={busy}
      onClick={onPress}
      className={cx(
        "grid size-[52px] shrink-0 cursor-pointer place-items-center rounded-dock-button border transition-colors duration-150 disabled:cursor-wait disabled:opacity-60",
        pressed ? "border-transparent bg-pearl text-on-pearl" : "border-white/10 bg-white/6 text-fg hover:bg-white/14",
      )}
    >
      <Icon name={icon} size={20} struck={pressed && strikeWhenPressed} />
    </button>
  );
}

type DockButtonProps = {
  readonly icon: IconName;
  readonly label: string;
  readonly onPress: () => void;
  readonly className?: string;
};

function DockButton({ icon, label, onPress, className }: DockButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onPress}
      className={cx(
        "grid size-[52px] shrink-0 cursor-pointer place-items-center rounded-dock-button border border-white/10 bg-white/6 text-fg transition-colors duration-150 hover:bg-white/14",
        className,
      )}
    >
      <Icon name={icon} size={20} />
    </button>
  );
}
