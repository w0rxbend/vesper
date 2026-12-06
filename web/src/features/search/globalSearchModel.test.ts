import { describe, expect, it } from "vitest";
import type { Bookmark, Contact, MessageSearchHit, RoomSummary } from "../../lib/api/schemas.ts";
import {
  buildGlobalSearch,
  EMPTY_FILTERS,
  groupHitsByRoom,
  messageHref,
  peopleChoices,
  roomChoices,
  searchDialogClass,
} from "./globalSearchModel.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

function hit(n: number, roomId: string, roomName: string, snippet: string): MessageSearchHit {
  return {
    id: uuid(n),
    room: { id: roomId, name: roomName },
    author: { id: uuid(200), handle: "ada", displayName: "Ada" },
    createdAt: 1_700_000_000_000,
    kind: "text",
    snippet,
    files: [],
  };
}

describe("global search request", () => {
  it("sends FTS punctuation as plain words", () => {
    const built = buildGlobalSearch({ query: 'quote* NEAR "a:b"', filters: EMPTY_FILTERS, sort: "relevance" });
    expect(built.request?.q).toBe('quote* NEAR "a:b"');
    expect(built.notice).toBeNull();
  });

  it("asks for a person when from: names someone and no person is picked", () => {
    const built = buildGlobalSearch({ query: "from:ada ledger", filters: EMPTY_FILTERS, sort: "relevance" });
    expect(built.request).toBeNull();
    expect(built.notice).toBe("Pick the person with the Person filter.");
  });

  it("uses the picked person even when the box also says from:", () => {
    const built = buildGlobalSearch({
      query: "from:ada ledger",
      filters: { ...EMPTY_FILTERS, authorId: uuid(8) },
      sort: "recent",
    });
    expect(built.request).toMatchObject({ q: "ledger", authorId: uuid(8), sort: "recent" });
  });
});

describe("global search results", () => {
  it("groups hits by room in the order the server returned them", () => {
    const night = uuid(50);
    const studio = uuid(51);
    const groups = groupHitsByRoom([
      hit(1, night, "Night", "alpha"),
      hit(3, studio, "Studio", "gamma"),
      hit(2, night, "Night", "beta"),
    ]);
    expect(groups.map((group) => group.roomName)).toEqual(["Night", "Studio"]);
    expect(groups[0]?.hits.map((row) => row.snippet)).toEqual(["alpha", "beta"]);
    expect(groups[1]?.hits.map((row) => row.snippet)).toEqual(["gamma"]);
  });

  it("points a hit at that message in its room", () => {
    const row = hit(4, uuid(50), "Night", "alpha");
    expect(messageHref(row)).toBe(`/rooms/${row.room.id}?at=${row.id}`);
  });
});

describe("search panel frame", () => {
  it("is a full-screen sheet at phone width and a centered dialog otherwise", () => {
    expect(searchDialogClass("sheet")).toContain("h-dvh");
    expect(searchDialogClass("sheet")).toContain("w-full");
    expect(searchDialogClass("sheet")).toContain("max-w-none");
    expect(searchDialogClass("sheet")).not.toContain("mt-[12dvh]");
    expect(searchDialogClass("dialog")).toContain("mt-[12dvh]");
  });
});

describe("search filter choices", () => {
  it("names a direct room by the other person", () => {
    const direct: RoomSummary = {
      id: uuid(3),
      name: "direct",
      kind: "direct",
      creatorId: uuid(1),
      memberCount: 2,
      callMode: "idle",
      lastMessage: null,
      peer: { id: uuid(9), handle: "bob_k", displayName: "Bob Kim", avatarUrl: null },
      unreadCount: 0,
      lastReadMessageId: null,
    };
    expect(roomChoices([direct])).toEqual([{ id: uuid(3), label: "Bob Kim" }]);
  });

  it("lists contacts and other favorites by name", () => {
    const contacts: Contact[] = [
      { id: uuid(8), handle: "ada", displayName: "Ada", avatarUrl: null, presence: "online", statusText: null },
    ];
    const bookmarks: Bookmark[] = [
      {
        kind: "account",
        id: uuid(30),
        accountId: uuid(8),
        handle: "ada",
        displayName: "Ada Lovelace",
        avatarUrl: null,
        presence: "online",
        statusText: null,
        isContact: true,
        directRoomId: null,
      },
      {
        kind: "account",
        id: uuid(31),
        accountId: uuid(9),
        handle: "bob_k",
        displayName: "Bob Kim",
        avatarUrl: null,
        presence: "idle",
        statusText: null,
        isContact: false,
        directRoomId: null,
      },
    ];
    expect(peopleChoices(contacts, bookmarks)).toEqual([
      { id: uuid(8), label: "Ada" },
      { id: uuid(9), label: "Bob Kim" },
    ]);
  });
});
