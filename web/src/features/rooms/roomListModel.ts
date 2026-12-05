import type { RoomSummary } from "../../lib/api/schemas.ts";
import { PINNED_ROOMS_MAX } from "../../lib/settings/schema.ts";

/*
  The room list as pure functions: search, filters, sort, the pinned section and its order, and
  the keyboard order used by Alt+Up/Down. The sidebar, the phone list, and the quick switcher all
  build on these, so they always agree on what "next room" means.
*/

export const ROOM_FILTERS = ["all", "unread", "direct", "groups", "live"] as const;
export type RoomFilter = (typeof ROOM_FILTERS)[number];
export type RoomSort = "activity" | "name";

export const FILTER_LABEL: Record<RoomFilter, string> = {
  all: "All",
  unread: "Unread",
  direct: "Direct",
  groups: "Groups",
  live: "Live",
};

/** The name a person sees: the other member for a direct room, the room name otherwise. */
export function roomTitle(room: RoomSummary): string {
  return room.peer?.displayName ?? room.name;
}

export function isLive(room: RoomSummary): boolean {
  return room.callMode !== "idle";
}

/**
 * A fuzzy match score of `query` in `text`, or null when the query's letters do not all appear in
 * order. Matches at the start, at word starts, and in runs score higher, so "dsp" ranks "Design
 * sprint" above "wordsmith paper".
 */
export function fuzzyScore(query: string, text: string): number | null {
  const needle = query.toLowerCase();
  const hay = text.toLowerCase();
  if (needle.length === 0) return 0;
  const direct = hay.indexOf(needle);
  if (direct !== -1) return 100 - Math.min(direct, 50) + (direct === 0 || /[\s@_-]/.test(hay[direct - 1] ?? "") ? 40 : 0);
  // Two passes: one that jumps to word starts when it can, one that takes each letter as early as
  // possible. The first finds "d·s" in "Design sprint"; the second still matches when the jump
  // would skip letters the rest of the query needs.
  const preferred = subsequenceScore(needle, hay, true);
  const greedy = subsequenceScore(needle, hay, false);
  if (preferred === null) return greedy;
  return greedy === null ? preferred : Math.max(preferred, greedy);
}

function isWordStart(text: string, index: number): boolean {
  return index === 0 || /[\s@_-]/.test(text[index - 1] ?? "");
}

function nextWordStart(text: string, letter: string, from: number): number {
  for (let index = text.indexOf(letter, from); index !== -1; index = text.indexOf(letter, index + 1)) {
    if (isWordStart(text, index)) return index;
  }
  return -1;
}

function subsequenceScore(needle: string, hay: string, preferWordStarts: boolean): number | null {
  let score = 0;
  let at = -1;
  let run = 0;
  for (const letter of needle) {
    const following = hay[at + 1] === letter ? at + 1 : -1;
    const jump = preferWordStarts && following === -1 ? nextWordStart(hay, letter, at + 1) : -1;
    const found = following !== -1 ? following : jump !== -1 ? jump : hay.indexOf(letter, at + 1);
    if (found === -1) return null;
    run = found === at + 1 ? run + 1 : 0;
    score += 1 + run * 2 + (isWordStart(hay, found) ? 5 : 0);
    at = found;
  }
  return score;
}

/** The best score over the room name, the title, and the direct peer's handle and display name. */
export function roomMatch(room: RoomSummary, query: string): number | null {
  const fields = [roomTitle(room), room.name, room.peer?.handle ?? "", room.peer === null ? "" : `@${room.peer.handle}`];
  let best: number | null = null;
  for (const field of fields) {
    if (field.length === 0) continue;
    const score = fuzzyScore(query, field);
    if (score !== null && (best === null || score > best)) best = score;
  }
  return best;
}

export function passesFilter(room: RoomSummary, filter: RoomFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "unread":
      return room.unreadCount > 0;
    case "direct":
      return room.kind === "direct";
    case "groups":
      return room.kind === "group";
    case "live":
      return isLive(room);
  }
}

function lastActivity(room: RoomSummary): number {
  return room.lastMessage?.createdAt ?? 0;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function compareRooms(sort: RoomSort): (a: RoomSummary, b: RoomSummary) => number {
  const byName = (a: RoomSummary, b: RoomSummary) => collator.compare(roomTitle(a), roomTitle(b)) || a.id.localeCompare(b.id);
  if (sort === "name") return byName;
  return (a, b) => lastActivity(b) - lastActivity(a) || byName(a, b);
}

export type ArrangedRooms = {
  /** Pinned rooms in the person's order. Empty while searching: a search shows one ranked list. */
  readonly pinned: readonly RoomSummary[];
  readonly others: readonly RoomSummary[];
};

export type ArrangeOptions = {
  readonly query: string;
  readonly filter: RoomFilter;
  readonly sort: RoomSort;
  readonly pinned: readonly string[];
};

export function arrangeRooms(rooms: readonly RoomSummary[], options: ArrangeOptions): ArrangedRooms {
  const filtered = rooms.filter((room) => passesFilter(room, options.filter));
  const query = options.query.trim();
  if (query.length > 0) {
    const compare = compareRooms(options.sort);
    const ranked = filtered
      .map((room) => ({ room, score: roomMatch(room, query) }))
      .filter((entry): entry is { room: RoomSummary; score: number } => entry.score !== null)
      .sort((a, b) => b.score - a.score || compare(a.room, b.room))
      .map((entry) => entry.room);
    return { pinned: [], others: ranked };
  }
  const byId = new Map(filtered.map((room) => [room.id, room]));
  const pinnedSet = new Set(options.pinned);
  const pinned = options.pinned.map((id) => byId.get(id)).filter((room): room is RoomSummary => room !== undefined);
  const others = filtered.filter((room) => !pinnedSet.has(room.id)).sort(compareRooms(options.sort));
  return { pinned, others };
}

/** Every room in list order (pinned first, then sorted), for keyboard moves between rooms. */
export function navigationOrder(rooms: readonly RoomSummary[], sort: RoomSort, pinned: readonly string[]): readonly RoomSummary[] {
  const arranged = arrangeRooms(rooms, { query: "", filter: "all", sort, pinned });
  return [...arranged.pinned, ...arranged.others];
}

/** The room `step` places from `currentId` in `order`, wrapping around; the first or last when nothing is open. */
export function adjacentRoom(order: readonly RoomSummary[], currentId: string | null, step: 1 | -1): RoomSummary | null {
  if (order.length === 0) return null;
  const index = currentId === null ? -1 : order.findIndex((room) => room.id === currentId);
  if (index === -1) return (step === 1 ? order[0] : order[order.length - 1]) ?? null;
  return order[(index + step + order.length) % order.length] ?? null;
}

/** The next room with unread messages in direction `step`, skipping the open one; null when none. */
export function nextUnreadRoom(order: readonly RoomSummary[], currentId: string | null, step: 1 | -1): RoomSummary | null {
  const count = order.length;
  const current = currentId === null ? -1 : order.findIndex((room) => room.id === currentId);
  // With nothing open, start just outside the list so the first step lands on its first or last room.
  const origin = current !== -1 ? current : step === 1 ? -1 : count;
  for (let offset = 1; offset <= count; offset += 1) {
    const room = order[(((origin + step * offset) % count) + count) % count];
    if (room !== undefined && room.id !== currentId && room.unreadCount > 0) return room;
  }
  return null;
}

/** Pins a room at the end, or unpins it. The settings document holds at most PINNED_ROOMS_MAX. */
export function togglePinned(pinned: readonly string[], roomId: string): readonly string[] {
  if (pinned.includes(roomId)) return pinned.filter((id) => id !== roomId);
  return [...pinned, roomId].slice(-PINNED_ROOMS_MAX);
}

/** Moves a pinned room to `toIndex` (clamped), keeping the others in order. */
export function movePinned(pinned: readonly string[], roomId: string, toIndex: number): readonly string[] {
  const from = pinned.indexOf(roomId);
  if (from === -1) return pinned;
  const rest = pinned.filter((id) => id !== roomId);
  const target = Math.max(0, Math.min(rest.length, toIndex));
  if (target === from) return pinned;
  return [...rest.slice(0, target), roomId, ...rest.slice(target)];
}
