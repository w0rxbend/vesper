import {
  isTrackReference,
  useConnectionQualityIndicator,
  useIsMuted,
  useIsSpeaking,
  VideoTrack,
  type TrackReferenceOrPlaceholder,
} from "@livekit/components-react";
import { ConnectionQuality, Track, type Participant } from "livekit-client";
import { initialsOf, pickFor } from "../../lib/format.ts";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";

export type TileSize = "stage" | "focus" | "thumb";

type TileProps = {
  readonly trackRef: TrackReferenceOrPlaceholder;
  readonly nameOf: (participant: Participant) => string;
  readonly size: TileSize;
  readonly className?: string;
};

/** One person (camera or avatar) or one shared screen in the call stage. */
export function ParticipantTile({ trackRef, nameOf, size, className }: TileProps) {
  const { participant } = trackRef;
  const name = nameOf(participant);
  const speaking = useIsSpeaking(participant);
  const micMuted = useIsMuted({ participant, source: Track.Source.Microphone });
  const videoMuted = useIsMuted(trackRef);
  const screen = trackRef.source === Track.Source.ScreenShare;
  const showVideo = isTrackReference(trackRef) && !videoMuted;
  const caption = screen ? `${name} is presenting` : name;
  const note = screen ? null : participant.isLocal ? "You" : showVideo ? null : "Camera off";

  return (
    <figure
      aria-label={screen ? `${name}'s shared screen` : `${name}${speaking ? ", speaking" : ""}${micMuted ? ", muted" : ""}`}
      className={cx(
        "relative m-0 min-h-0 overflow-hidden border-2 transition-[border-color] duration-200",
        size === "thumb" ? "rounded-[16px]" : "rounded-tile",
        speaking && !screen ? "border-mint" : screen ? "border-accent" : "border-transparent",
        className,
      )}
      style={{ background: screen ? "linear-gradient(140deg,#1c2a6b,#3b1d8f 55%,#6b1f5a)" : tileBackground(participant.identity) }}
    >
      {showVideo ? (
        <VideoTrack
          trackRef={trackRef}
          className={cx("absolute inset-0 size-full", screen ? "object-contain" : "object-cover", participant.isLocal && !screen && "-scale-x-100")}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center">
          <span
            aria-hidden="true"
            className={cx(
              "grid place-items-center rounded-full border border-white/20 bg-white/12 font-display font-semibold text-white",
              size === "thumb" ? "size-11 text-base" : "size-24 text-[30px]",
              speaking && "motion-safe:animate-speak",
            )}
          >
            {initialsOf(name)}
          </span>
        </div>
      )}
      {size === "thumb" ? (
        <figcaption className="absolute inset-x-1.5 bottom-1.5 truncate rounded-lg bg-veil px-1.5 py-0.5 text-[11px] font-medium backdrop-blur">
          {caption}
        </figcaption>
      ) : (
        <>
          <figcaption className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-xl bg-veil px-2.5 py-1.5 text-[13px] font-medium backdrop-blur-md">
            <span className="truncate">{caption}</span>
            {note === null ? null : <span className="shrink-0 text-[11px] text-fg-soft">{note}</span>}
          </figcaption>
          <div className="absolute top-3 right-3 flex items-center gap-1.5">
            {screen ? null : <MicChip muted={micMuted} speaking={speaking} />}
            <QualityBars participant={participant} />
          </div>
        </>
      )}
    </figure>
  );
}

function MicChip({ muted, speaking }: { readonly muted: boolean; readonly speaking: boolean }) {
  const label = muted ? "Muted" : speaking ? "Speaking" : "Mic on";
  return (
    <span
      className={cx(
        "flex items-center gap-1 rounded-[10px] bg-veil px-2 py-1 text-[11px] font-medium backdrop-blur",
        muted ? "text-coral-soft" : speaking ? "text-mint-soft" : "text-fg-soft",
      )}
    >
      <Icon name="mic" size={12} struck={muted} />
      {label}
    </span>
  );
}

const QUALITY_BARS: Record<ConnectionQuality, number> = {
  [ConnectionQuality.Excellent]: 3,
  [ConnectionQuality.Good]: 2,
  [ConnectionQuality.Poor]: 1,
  [ConnectionQuality.Lost]: 0,
  [ConnectionQuality.Unknown]: -1,
};

const QUALITY_WORDS: Record<ConnectionQuality, string> = {
  [ConnectionQuality.Excellent]: "excellent",
  [ConnectionQuality.Good]: "good",
  [ConnectionQuality.Poor]: "poor",
  [ConnectionQuality.Lost]: "lost",
  [ConnectionQuality.Unknown]: "unknown",
};

/** Three signal bars; poor and lost turn coral so a weak link is visible at a glance. */
export function QualityBars({ participant }: { readonly participant: Participant }) {
  const { quality } = useConnectionQualityIndicator({ participant });
  const bars = QUALITY_BARS[quality];
  if (bars < 0) return null;
  const weak = bars <= 1;
  return (
    <span
      role="img"
      aria-label={`Connection ${QUALITY_WORDS[quality]}`}
      title={`Connection ${QUALITY_WORDS[quality]}`}
      className="flex h-[26px] items-end gap-[2px] rounded-[10px] bg-veil px-2 py-1.5 backdrop-blur"
    >
      {[1, 2, 3].map((level) => (
        <span
          key={level}
          className={cx("w-[3px] rounded-full", level <= bars ? (weak ? "bg-coral" : "bg-mint") : "bg-white/20")}
          style={{ height: `${level * 4 + 2}px` }}
        />
      ))}
    </span>
  );
}

const TILE_GRADIENTS = [
  "linear-gradient(140deg,#4c1d95,#be185d)",
  "linear-gradient(140deg,#0f766e,#1d4ed8)",
  "linear-gradient(140deg,#7c2d12,#a21caf)",
  "linear-gradient(140deg,#1e293b,#334155)",
] as const;

function tileBackground(identity: string): string {
  return pickFor(identity, TILE_GRADIENTS);
}
