import type { Bookmark, Contact, RoomSummary } from "../../lib/api/schemas.ts";
import { fuzzyScore, roomMatch, roomTitle } from "../rooms/roomListModel.ts";

/** One choice in the quick switcher: a room, a person, or a command such as message search. */
export type SwitcherItem =
  | { readonly kind: "room"; readonly key: string; readonly label: string; readonly detail: string; readonly room: RoomSummary }
  | {
      readonly kind: "person";
      readonly key: string;
      readonly label: string;
      readonly detail: string;
      readonly accountId: string;
      readonly avatarUrl: string | null;
      /** The existing direct room, when there is one. */
      readonly directRoomId: string | null;
      /** Only contacts can have a direct room opened for them. */
      readonly isContact: boolean;
    }
  | {
      readonly kind: "command";
      readonly key: string;
      readonly label: string;
      readonly detail: string;
      readonly command: "search-messages";
    };

const SEARCH_COMMAND: SwitcherItem = {
  kind: "command",
  key: "command-search-messages",
  label: "Search messages",
  detail: "Across every room",
  command: "search-messages",
};

export type SwitcherGroup = { readonly label: string; readonly items: readonly SwitcherItem[] };

export type SwitcherSource = {
  /** Rooms in list order (pinned first). */
  readonly rooms: readonly RoomSummary[];
  readonly contacts: readonly Contact[];
  readonly bookmarks: readonly Bookmark[];
};

const ROOM_LIMIT = 8;
const PEOPLE_LIMIT = 6;

type Person = { readonly id: string; readonly handle: string; readonly displayName: string; readonly avatarUrl: string | null; readonly statusText: string | null; readonly isContact: boolean; readonly directRoomId: string | null };

function personItem(person: Person, group: string): SwitcherItem {
  return {
    kind: "person",
    key: `${group}-${person.id}`,
    label: person.displayName,
    detail: person.statusText ?? `@${person.handle}`,
    accountId: person.id,
    avatarUrl: person.avatarUrl,
    directRoomId: person.directRoomId,
    isContact: person.isContact,
  };
}

function roomItem(room: RoomSummary): SwitcherItem {
  const detail = room.kind === "direct" ? (room.peer === null ? "Direct room" : `@${room.peer.handle}`) : `Group · ${room.memberCount} members`;
  return { kind: "room", key: `room-${room.id}`, label: roomTitle(room), detail, room };
}

function personScore(person: Person, query: string): number | null {
  const name = fuzzyScore(query, person.displayName);
  const handle = fuzzyScore(query.replace(/^@/, ""), person.handle);
  if (name === null) return handle;
  return handle === null ? name : Math.max(name, handle);
}

function rank<T>(rows: readonly T[], score: (row: T) => number | null, limit: number): T[] {
  return rows
    .map((row, index) => ({ row, index, score: score(row) }))
    .filter((entry): entry is { row: T; index: number; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.row);
}

/**
 * The switcher's groups for a query. With no query: the first rooms in list order and every
 * favorite. With a query: the best fuzzy matches among rooms, favorites, and the other contacts.
 */
export function buildSwitcher(source: SwitcherSource, rawQuery: string): readonly SwitcherGroup[] {
  const query = rawQuery.trim();
  const directRooms = new Map(source.rooms.filter((room) => room.kind === "direct" && room.peer !== null).map((room) => [room.peer?.id ?? "", room.id]));
  const contactIds = new Set(source.contacts.map((contact) => contact.id));
  const favorites: Person[] = source.bookmarks.flatMap((row) =>
    row.kind === "account"
      ? [
          {
            id: row.accountId,
            handle: row.handle ?? "unknown",
            displayName: row.displayName ?? row.handle ?? "Account",
            avatarUrl: row.avatarUrl,
            statusText: row.statusText,
            isContact: row.isContact ?? contactIds.has(row.accountId),
            directRoomId: row.directRoomId ?? directRooms.get(row.accountId) ?? null,
          },
        ]
      : [],
  );
  const favoriteIds = new Set(favorites.map((person) => person.id));
  const contacts: Person[] = source.contacts
    .filter((contact) => !favoriteIds.has(contact.id))
    .map((contact) => ({
      id: contact.id,
      handle: contact.handle,
      displayName: contact.displayName,
      avatarUrl: contact.avatarUrl,
      statusText: contact.statusText,
      isContact: true,
      directRoomId: directRooms.get(contact.id) ?? null,
    }));

  const rooms = query.length === 0 ? source.rooms.slice(0, ROOM_LIMIT) : rank(source.rooms, (room) => roomMatch(room, query), ROOM_LIMIT);
  const groups: SwitcherGroup[] = [
    { label: "Rooms", items: rooms.map(roomItem) },
    {
      label: "Favorites",
      items: (query.length === 0 ? favorites.slice(0, PEOPLE_LIMIT) : rank(favorites, (person) => personScore(person, query), PEOPLE_LIMIT)).map((person) =>
        personItem(person, "favorite"),
      ),
    },
    {
      label: "Contacts",
      items: query.length === 0 ? [] : rank(contacts, (person) => personScore(person, query), PEOPLE_LIMIT).map((person) => personItem(person, "contact")),
    },
  ];
  return withSearchCommand(
    groups.filter((group) => group.items.length > 0),
    query,
  );
}

/** Shown with an empty box, and when the query is the start of "search" or "messages". */
function wantsSearchCommand(query: string): boolean {
  if (query.length === 0) return true;
  if (query.length < 3) return false;
  const needle = query.toLowerCase();
  return "search".startsWith(needle) || "messages".startsWith(needle) || "search messages".startsWith(needle);
}

function withSearchCommand(groups: readonly SwitcherGroup[], query: string): readonly SwitcherGroup[] {
  if (!wantsSearchCommand(query)) return groups;
  const actions: SwitcherGroup = { label: "Actions", items: [SEARCH_COMMAND] };
  return query.length === 0 ? [...groups, actions] : [actions, ...groups];
}
