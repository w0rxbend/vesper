import { useSpeakingParticipants, useTracks, type TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { Track, type Participant } from "livekit-client";
import { useCallback, useMemo } from "react";
import type { PublicAccount } from "../../lib/api/schemas.ts";
import { cx } from "../../ui/cx.ts";
import { ParticipantTile } from "./ParticipantTile.tsx";

export type StageLayout = "grid" | "speaker";

const SOURCES = [
  { source: Track.Source.Camera, withPlaceholder: true },
  { source: Track.Source.ScreenShare, withPlaceholder: false },
] as const;

type StageProps = {
  readonly layout: StageLayout;
  readonly members: readonly PublicAccount[];
};

/** The tiles of the live call: a grid of everyone, or one large speaker or screen with a strip below. */
export function CallStage({ layout, members }: StageProps) {
  const tracks = useTracks([...SOURCES], { onlySubscribed: false });
  const speaking = useSpeakingParticipants();
  const names = useMemo(() => new Map(members.map((member) => [member.id, member.displayName])), [members]);
  const nameOf = useCallback(
    (participant: Participant) => names.get(participant.identity) ?? (participant.name || "Guest"),
    [names],
  );

  const screens = tracks.filter((ref) => ref.source === Track.Source.ScreenShare);
  const cameras = tracks.filter((ref) => ref.source === Track.Source.Camera);

  if (layout === "speaker") {
    const main = screens[0] ?? speakerTile(cameras, speaking) ?? cameras[0];
    const strip = tracks.filter((ref) => ref !== main);
    return (
      <section aria-label="Call stage" className="flex min-h-0 flex-1 flex-col gap-3.5">
        {main === undefined ? null : <ParticipantTile trackRef={main} nameOf={nameOf} size="focus" className="min-h-[260px] flex-1" />}
        {strip.length === 0 ? null : (
          <ul className="m-0 flex list-none gap-3 overflow-x-auto p-0 pb-1 scroll-quiet" aria-label="Other participants">
            {strip.map((ref) => (
              <li key={tileKey(ref)} className="shrink-0">
                <ParticipantTile trackRef={ref} nameOf={nameOf} size="thumb" className="h-[92px] w-[150px]" />
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  const ordered = [...screens, ...cameras];
  return (
    <section
      aria-label="Call stage"
      className={cx(
        "grid min-h-0 flex-1 auto-rows-fr gap-3 md:gap-4",
        ordered.length <= 1 ? "grid-cols-1" : "grid-cols-[repeat(auto-fit,minmax(min(280px,100%),1fr))]",
      )}
    >
      {ordered.map((ref) => (
        <ParticipantTile key={tileKey(ref)} trackRef={ref} nameOf={nameOf} size="stage" className="min-h-[180px]" />
      ))}
    </section>
  );
}

function speakerTile(cameras: readonly TrackReferenceOrPlaceholder[], speaking: readonly Participant[]) {
  const loudest = speaking.find((participant) => !participant.isLocal) ?? speaking[0];
  if (loudest === undefined) return cameras.find((ref) => !ref.participant.isLocal);
  return cameras.find((ref) => ref.participant.identity === loudest.identity);
}

function tileKey(ref: TrackReferenceOrPlaceholder): string {
  return `${ref.participant.identity}:${ref.source}`;
}
