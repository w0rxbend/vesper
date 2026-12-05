import { describe, expect, it } from "vitest";
import type { RoomSummary } from "../../lib/api/schemas.ts";
import {
  adjacentRoom,
  arrangeRooms,
  fuzzyScore,
  movePinned,
  navigationOrder,
  nextUnreadRoom,
  togglePinned,
} from "./roomListModel.ts";

let counter = 0;
function room(name: string, change: Partial<RoomSummary> = {}): RoomSummary {
  counter += 1;
  const id = `00000000-0000-4000-8000-${counter.toString().padStart(12, "0")}`;
  return {
    id,
    name,
    kind: "group",
    creatorId: id,
    memberCount: 2,
    callMode: "idle",
    lastMessage: null,
    peer: null,
    unreadCount: 0,
    lastReadMessageId: null,
    ...change,
  };
}

function at(createdAt: number) {
  return { authorId: "00000000-0000-4000-8000-000000000999", body: "hi", kind: "text" as const, createdAt };
}

const design = room("Design sprint", { lastMessage: at(300), unreadCount: 2 });
const words = room("Wordsmith paper", { lastMessage: at(500) });
const alice = room("direct", {
  kind: "direct",
  peer: { id: "00000000-0000-4000-8000-000000000a11", handle: "alice_w", displayName: "Alice Wong", avatarUrl: null },
  lastMessage: at(100),
});
const standup = room("Standup", { callMode: "voice", lastMessage: at(200), unreadCount: 1 });
const all = [design, words, alice, standup];
const none = { query: "", filter: "all" as const, sort: "activity" as const, pinned: [] as string[] };

describe("fuzzy search", () => {
  it("ranks word-start matches above scattered letters", () => {
    const sprint = fuzzyScore("dsp", "Design sprint");
    const scattered = fuzzyScore("dsp", "wordsmith paper");
    expect(sprint).not.toBeNull();
    expect(scattered).not.toBeNull();
    expect(sprint ?? 0).toBeGreaterThan(scattered ?? 0);
  });

  it("refuses letters out of order", () => {
    expect(fuzzyScore("tsd", "Design sprint")).toBeNull();
  });

  it("finds a direct room by the peer's handle and display name", () => {
    expect(arrangeRooms(all, { ...none, query: "@alice" }).others).toEqual([alice]);
    expect(arrangeRooms(all, { ...none, query: "wong" }).others).toEqual([alice]);
  });

  it("shows one ranked list while searching, pins included", () => {
    const result = arrangeRooms(all, { ...none, query: "dsp", pinned: [design.id] });
    expect(result.pinned).toEqual([]);
    expect(result.others[0]).toBe(design);
  });
});

describe("filters and sort", () => {
  it("filters unread, direct, groups, and live rooms", () => {
    expect(arrangeRooms(all, { ...none, filter: "unread" }).others).toEqual([design, standup]);
    expect(arrangeRooms(all, { ...none, filter: "direct" }).others).toEqual([alice]);
    expect(arrangeRooms(all, { ...none, filter: "groups" }).others).toHaveLength(3);
    expect(arrangeRooms(all, { ...none, filter: "live" }).others).toEqual([standup]);
  });

  it("sorts by latest activity or by name", () => {
    expect(arrangeRooms(all, none).others.map((r) => r.name)).toEqual(["Wordsmith paper", "Design sprint", "Standup", "direct"]);
    expect(arrangeRooms(all, { ...none, sort: "name" }).others.map((r) => r.name)).toEqual(["direct", "Design sprint", "Standup", "Wordsmith paper"]);
  });
});

describe("pinned rooms", () => {
  it("keeps pinned rooms in the saved order, apart from the rest", () => {
    const result = arrangeRooms(all, { ...none, pinned: [standup.id, alice.id] });
    expect(result.pinned).toEqual([standup, alice]);
    expect(result.others).toEqual([words, design]);
  });

  it("applies the filter to pinned rooms too", () => {
    expect(arrangeRooms(all, { ...none, filter: "unread", pinned: [alice.id, standup.id] }).pinned).toEqual([standup]);
  });

  it("pins at the end and unpins", () => {
    expect(togglePinned([design.id], words.id)).toEqual([design.id, words.id]);
    expect(togglePinned([design.id, words.id], design.id)).toEqual([words.id]);
  });

  it("reorders, clamping the target", () => {
    const pins = ["a", "b", "c", "d"];
    expect(movePinned(pins, "a", 2)).toEqual(["b", "c", "a", "d"]);
    expect(movePinned(pins, "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(movePinned(pins, "b", 99)).toEqual(["a", "c", "d", "b"]);
    expect(movePinned(pins, "b", 1)).toBe(pins);
    expect(movePinned(pins, "x", 0)).toBe(pins);
  });

});

describe("keyboard order", () => {
  const order = navigationOrder(all, "activity", [alice.id]);

  it("puts pinned rooms first", () => {
    expect(order.map((r) => r.id)).toEqual([alice.id, words.id, design.id, standup.id]);
  });

  it("moves to the next and previous room, wrapping", () => {
    expect(adjacentRoom(order, alice.id, 1)).toBe(words);
    expect(adjacentRoom(order, alice.id, -1)).toBe(standup);
    expect(adjacentRoom(order, null, 1)).toBe(alice);
    expect(adjacentRoom(order, null, -1)).toBe(standup);
    expect(adjacentRoom([], null, 1)).toBeNull();
  });

  it("jumps to the next unread room in either direction", () => {
    expect(nextUnreadRoom(order, alice.id, 1)).toBe(design);
    expect(nextUnreadRoom(order, design.id, 1)).toBe(standup);
    expect(nextUnreadRoom(order, standup.id, 1)).toBe(design);
    expect(nextUnreadRoom(order, alice.id, -1)).toBe(standup);
    expect(nextUnreadRoom(order, null, -1)).toBe(standup);
    expect(nextUnreadRoom([alice, words], alice.id, 1)).toBeNull();
  });
});
