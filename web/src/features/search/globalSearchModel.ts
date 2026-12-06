import type { Bookmark, Contact, MessageSearchHit, RoomSummary } from "../../lib/api/schemas.ts";
import {
  parseSearchQuery,
  searchableText,
  type MessageSearch,
  type ParsedSearch,
} from "../../lib/search/parseQuery.ts";
import { roomTitle } from "../rooms/roomListModel.ts";

/** Phone width from the task: the panel becomes a full-screen sheet at this size. */
export const SEARCH_SHEET_QUERY = "(max-width: 390px)";

const MANY_WORDS = 10;
const MAX_TEXT = 200;
const DATE_NOTICE = "Use a date like 2024-06-01.";
const PERSON_NOTICE = "Pick the person with the Person filter.";

export type SearchSort = "relevance" | "recent";

export type SearchFilters = {
  readonly roomId: string | null;
  readonly authorId: string | null;
  readonly hasFile: boolean;
  readonly afterDay: string;
  readonly beforeDay: string;
};

export const EMPTY_FILTERS: SearchFilters = {
  roomId: null,
  authorId: null,
  hasFile: false,
  afterDay: "",
  beforeDay: "",
};

export type GlobalSearchDraft = {
  readonly query: string;
  readonly filters: SearchFilters;
  readonly sort: SearchSort;
};

export type BuiltSearch = {
  readonly request: MessageSearch | null;
  readonly notice: string | null;
};

export type NamedId = { readonly id: string; readonly label: string };

export type HitGroup = {
  readonly roomId: string;
  readonly roomName: string;
  readonly hits: readonly MessageSearchHit[];
};

type DateBounds = { readonly after: number | null; readonly before: number | null; readonly bad: boolean };
type DayBound = { readonly millis: number | null; readonly bad: boolean };

const SHEET_FRAME = "m-0 h-dvh max-h-none w-full max-w-none rounded-none";
const DIALOG_FRAME = "mx-auto mt-[12dvh] max-h-[min(80dvh,40rem)] w-[min(100%-1.5rem,40rem)] rounded-[22px]";

export function searchDialogClass(layout: "sheet" | "dialog"): string {
  return layout === "sheet" ? SHEET_FRAME : DIALOG_FRAME;
}

export function messageHref(hit: MessageSearchHit): string {
  return `/rooms/${hit.room.id}?at=${encodeURIComponent(hit.id)}`;
}

export function buildGlobalSearch(draft: GlobalSearchDraft): BuiltSearch {
  const parsed = parseSearchQuery(draft.query);
  const dates = dateBounds(draft.filters, parsed);
  if (dates.bad) return { request: null, notice: DATE_NOTICE };
  if (parsed.from !== null && draft.filters.authorId === null) return { request: null, notice: PERSON_NOTICE };
  const text = searchableText(parsed);
  if (text === null) return { request: null, notice: missingTextNotice(draft.query, parsed) };
  return { request: requestOf(text, draft, dates, parsed), notice: null };
}

export function groupHitsByRoom(hits: readonly MessageSearchHit[]): readonly HitGroup[] {
  const order: string[] = [];
  const grouped = new Map<string, MessageSearchHit[]>();
  for (const hit of hits) appendHit(order, grouped, hit);
  return order.map((roomId) => toGroup(roomId, grouped.get(roomId) ?? []));
}

export function roomChoices(rooms: readonly RoomSummary[]): readonly NamedId[] {
  return rooms.map((room) => ({ id: room.id, label: roomTitle(room) }));
}

export function peopleChoices(contacts: readonly Contact[], bookmarks: readonly Bookmark[]): readonly NamedId[] {
  const people = new Map<string, string>();
  for (const contact of contacts) people.set(contact.id, contact.displayName);
  for (const bookmark of bookmarks) addBookmark(people, bookmark);
  return [...people.entries()]
    .map(([id, label]) => ({ id, label }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

function requestOf(text: string, draft: GlobalSearchDraft, dates: DateBounds, parsed: ParsedSearch): MessageSearch {
  return {
    q: text,
    roomId: draft.filters.roomId,
    authorId: draft.filters.authorId,
    hasFile: draft.filters.hasFile || parsed.hasFile,
    before: dates.before,
    after: dates.after,
    sort: draft.sort,
    offset: 0,
  };
}

function dateBounds(filters: SearchFilters, parsed: ParsedSearch): DateBounds {
  const after = boundOf("after", filters.afterDay);
  const before = boundOf("before", filters.beforeDay);
  if (after.bad || before.bad || parsed.dateError) return { after: null, before: null, bad: true };
  return { after: after.millis ?? parsed.after, before: before.millis ?? parsed.before, bad: false };
}

function boundOf(kind: "after" | "before", day: string): DayBound {
  if (day.trim().length === 0) return { millis: null, bad: false };
  const parsed = parseSearchQuery(`${kind}:${day.trim()}`);
  if (parsed.dateError) return { millis: null, bad: true };
  const millis = kind === "after" ? parsed.after : parsed.before;
  return { millis, bad: millis === null };
}

function missingTextNotice(query: string, parsed: ParsedSearch): string | null {
  if (query.trim().length === 0) return null;
  if (parsed.terms.length > MANY_WORDS) return "Use at most 10 words.";
  if (parsed.text.length > MAX_TEXT) return "Shorten the search to 200 characters.";
  return "Add a word to search.";
}

function appendHit(order: string[], grouped: Map<string, MessageSearchHit[]>, hit: MessageSearchHit): void {
  const existing = grouped.get(hit.room.id);
  if (existing === undefined) {
    order.push(hit.room.id);
    grouped.set(hit.room.id, [hit]);
    return;
  }
  existing.push(hit);
}

function toGroup(roomId: string, hits: readonly MessageSearchHit[]): HitGroup {
  return { roomId, roomName: hits[0]?.room.name ?? roomId, hits };
}

function addBookmark(people: Map<string, string>, bookmark: Bookmark): void {
  if (bookmark.kind !== "account" || people.has(bookmark.accountId)) return;
  people.set(bookmark.accountId, bookmark.displayName ?? bookmark.handle ?? "Account");
}
