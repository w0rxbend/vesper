import type { ScanHit } from "../../lib/search/localSearch.ts";

export type RoomMatches = {
  readonly ids: ReadonlySet<string>;
  readonly activeId: string | null;
  readonly onMissing: (messageId: string) => void;
};

export type SearchNoticeInput = {
  readonly dateError: boolean;
  readonly unknownFrom: string | null;
  readonly offline: boolean;
  readonly needsWord: boolean;
};

/** Server hits replace local ones. Null means the server has not answered, including when it failed. */
export function preferServerHits(
  localHits: readonly ScanHit[],
  serverHits: readonly ScanHit[] | null,
): readonly ScanHit[] {
  return serverHits ?? localHits;
}

/** First Enter lands on the first match. Later steps wrap, the way find-in-page does. */
export function advanceMatch(placed: number | null, count: number, direction: "next" | "previous"): number | null {
  if (count === 0) return null;
  if (placed === null) return direction === "previous" ? count - 1 : 0;
  const step = direction === "next" ? 1 : -1;
  return (placed + step + count) % count;
}

export function matchAnnouncement(count: number, placed: number | null, hasMore: boolean): string {
  if (count === 0) return "No matches";
  const total = hasMore ? `${count}+` : String(count);
  if (placed === null) return total === "1" ? "1 match" : `${total} matches`;
  return `${placed + 1} of ${total}`;
}

export function searchNotice(input: SearchNoticeInput): string | null {
  if (input.dateError) return "Use a date like 2024-06-01.";
  if (input.unknownFrom !== null) return `Nobody in this room is named ${input.unknownFrom}.`;
  if (input.offline) return "Showing saved messages.";
  if (input.needsWord) return "Add a word to search.";
  return null;
}

export function placedIndex(hits: readonly ScanHit[], placedId: string | null): number | null {
  if (placedId === null) return null;
  const index = hits.findIndex((hit) => hit.id === placedId);
  return index < 0 ? null : index;
}
