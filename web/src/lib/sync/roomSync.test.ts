import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/http.ts";
import type { MessageCursor } from "../api/client.ts";
import type { Message, MessageWindow } from "../api/schemas.ts";
import { deleteAccountDb, openAccountDb, type VesperDb } from "../store/db.ts";
import { MessageCache } from "../store/messageCache.ts";
import { LOG_PAGE, RoomSync, SERVER_PAGE, TOMBSTONE_SAFE_MS } from "./roomSync.ts";

const ROOM = "00000000-0000-4000-8000-0000000000aa";
const AUTHOR = "00000000-0000-4000-8000-0000000000bb";

/** Message n has a predictable UUID and was written at time n. */
function message(n: number, change: Partial<Message> = {}): Message {
  const tail = n.toString(16).padStart(12, "0");
  return {
    id: `00000000-0000-4000-8000-${tail}`,
    roomId: ROOM,
    authorId: AUTHOR,
    body: `message ${n}`,
    clientMessageId: `10000000-0000-4000-8000-${tail}`,
    kind: "text",
    files: [],
    deletionRequest: null,
    createdAt: n,
    ...change,
  };
}

const idOf = (n: number) => message(n).id;
const numbers = (page: readonly Message[]) => page.map((row) => row.createdAt);
/** Same radius the server uses for `around`: 25 before, the row, 25 after. */
const AROUND_RADIUS = 25;

function listed(messages: Message[], hasMore: boolean | null, deletedIds: string[]): MessageWindow {
  return { messages, hasMore, deletedIds, hasOlder: null, hasNewer: null };
}

/** A fake server holding `log` (oldest first) that answers the cursor forms like the real one. */
class FakeServer {
  log: Message[] = [];
  deleted: { id: string; at: number }[] = [];
  deltaSupported = true;
  requests: MessageCursor[] = [];
  deltaLimit = 200;

  readonly fetch = async (_roomId: string, cursor: MessageCursor): Promise<MessageWindow> => {
    this.requests.push(cursor);
    if ("around" in cursor) return this.around(cursor.around);
    if ("after" in cursor && this.deltaSupported) return this.after(cursor.after);
    if ("before" in cursor) return this.before(cursor.before);
    return listed(this.log.slice(-SERVER_PAGE).reverse(), null, []);
  };

  private around(messageId: string): MessageWindow {
    const index = this.log.findIndex((row) => row.id === messageId);
    if (index < 0) throw new ApiError(400, "invalid", "unknown message");
    const start = Math.max(0, index - AROUND_RADIUS);
    const end = Math.min(this.log.length, index + AROUND_RADIUS + 1);
    return {
      messages: this.log.slice(start, end).reverse(),
      hasMore: null,
      deletedIds: [],
      hasOlder: start > 0,
      hasNewer: end < this.log.length,
    };
  }

  private after(messageId: string): MessageWindow {
    const index = this.log.findIndex((row) => row.id === messageId);
    const anchor = this.log[index];
    if (anchor === undefined) throw new ApiError(400, "invalid", "unknown message");
    const newer = this.log.slice(index + 1);
    const deletedIds = this.deleted.filter((tomb) => tomb.at > (anchor.createdAt ?? 0)).map((tomb) => tomb.id);
    return listed(newer.slice(0, this.deltaLimit), newer.length > this.deltaLimit, deletedIds);
  }

  private before(messageId: string): MessageWindow {
    const index = this.log.findIndex((row) => row.id === messageId);
    return listed(this.log.slice(Math.max(0, index - SERVER_PAGE), index).reverse(), null, []);
  }

  write(...ns: number[]): void {
    this.log.push(...ns.map((n) => message(n)));
  }

  remove(n: number, at: number): void {
    this.log = this.log.filter((row) => row.id !== idOf(n));
    this.deleted.push({ id: idOf(n), at });
  }
}

let db: VesperDb;
let clock: number;
const now = () => clock;

beforeEach(async () => {
  clock = 1_000_000;
  db = await openAccountDb("test-account");
});

afterEach(async () => {
  db.close();
  await deleteAccountDb("test-account");
});

function setup(limits = { perRoom: 5_000, total: 60_000 }) {
  const server = new FakeServer();
  const cache = new MessageCache(db, limits, now);
  const sync = new RoomSync(cache, server.fetch, now);
  return { server, cache, sync };
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("first page", () => {
  it("fetches the newest page when nothing is stored, then serves later opens from the cache", async () => {
    const { server, sync } = setup();
    server.write(1, 2, 3);

    const first = await sync.firstPage(ROOM);
    const second = await sync.firstPage(ROOM);

    expect(first).toEqual({ page: [message(3), message(2), message(1)], fromCache: false });
    expect(second.fromCache).toBe(true);
    expect(numbers(second.page)).toEqual([3, 2, 1]);
    expect(server.requests).toHaveLength(1);
  });
});

describe("delta sync", () => {
  it("adds messages written after the mark and asks only for those", async () => {
    const { server, cache, sync } = setup();
    server.write(1, 2, 3);
    await sync.sync(ROOM);
    server.write(4, 5);

    await sync.sync(ROOM);

    expect(server.requests.at(-1)).toEqual({ after: idOf(3) });
    expect(numbers(await cache.newest(ROOM, 10))).toEqual([5, 4, 3, 2, 1]);
  });

  it("removes messages named in deletedIds (tombstones)", async () => {
    const { server, cache, sync } = setup();
    server.write(1, 2, 3);
    await sync.sync(ROOM);
    server.remove(2, 10);
    server.write(11);

    await sync.sync(ROOM);

    expect(numbers(await cache.newest(ROOM, 10))).toEqual([11, 3, 1]);
  });

  it("follows hasMore until the server has nothing newer", async () => {
    const { server, cache, sync } = setup();
    server.write(1);
    await sync.sync(ROOM);
    server.deltaLimit = 2;
    server.write(2, 3, 4, 5, 6);

    await sync.sync(ROOM);

    expect(server.requests.slice(1)).toEqual([{ after: idOf(1) }, { after: idOf(3) }, { after: idOf(5) }]);
    expect(numbers(await cache.newest(ROOM, 10))).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it("a socket frame stored after a gap does not hide the gap", async () => {
    const { server, cache, sync } = setup();
    server.write(1);
    await sync.sync(ROOM);
    server.write(2, 3);
    // Only message 3 arrived live; message 2 was missed while the socket was down.
    await cache.write(ROOM, { upserts: [message(3)] });

    await sync.sync(ROOM);

    expect(server.requests.at(-1)).toEqual({ after: idOf(1) });
    expect(numbers(await cache.newest(ROOM, 10))).toEqual([3, 2, 1]);
  });

  it("starts over from the newest page when the mark message was deleted", async () => {
    const { server, cache, sync } = setup();
    server.write(1, 2);
    await sync.sync(ROOM);
    server.remove(2, 5);
    server.write(6);

    await sync.sync(ROOM);

    expect(numbers(await cache.newest(ROOM, 10))).toEqual([6, 1]);
  });

  it("starts over when the last sync is older than the tombstone window", async () => {
    const { server, cache, sync } = setup();
    server.write(1, 2);
    await sync.sync(ROOM);
    server.log = server.log.filter((row) => row.id !== idOf(1)); // deleted, tombstone purged
    clock += TOMBSTONE_SAFE_MS + 1;

    await sync.sync(ROOM);

    expect(server.requests.at(-1)).toEqual({});
    expect(numbers(await cache.newest(ROOM, 10))).toEqual([2]);
  });

  it("joins a server without delta sync by its newest page", async () => {
    const { server, cache, sync } = setup();
    server.write(1, 2);
    await sync.sync(ROOM);
    server.deltaSupported = false;
    server.write(3);

    await sync.sync(ROOM);

    expect(numbers(await cache.newest(ROOM, 10))).toEqual([3, 2, 1]);
  });

  it("a frame keeps stored files while an HTTP page replaces the row", async () => {
    const { cache } = setup();
    const file = { id: "20000000-0000-4000-8000-000000000001", originalName: "a.png", mediaType: "image/png" };
    await cache.write(ROOM, { upserts: [message(1, { files: [file] })], authoritative: true });

    await cache.write(ROOM, { upserts: [message(1, { body: "edited" })] });
    const [afterFrame] = await cache.newest(ROOM, 1);
    await cache.write(ROOM, { upserts: [message(1, { body: "server copy" })], authoritative: true });
    const [afterPage] = await cache.newest(ROOM, 1);

    expect(afterFrame?.files).toEqual([file]);
    expect(afterFrame?.body).toBe("edited");
    expect(afterPage?.files).toEqual([]);
  });
});

describe("older pages", () => {
  it("reads stored history first, then asks the server with the oldest stored message", async () => {
    const { server, cache, sync } = setup();
    server.write(...range(1, 300));
    await sync.sync(ROOM); // stores 251..300

    const page = await sync.olderPage(ROOM, idOf(260), undefined);

    expect(server.requests.slice(1)).toEqual([{ before: idOf(251) }, { before: idOf(201) }]);
    expect(page).toHaveLength(LOG_PAGE);
    expect(numbers(page).slice(0, 3)).toEqual([259, 258, 257]);
    expect((await cache.newest(ROOM, 1000)).length).toBe(150);
  });

  it("gives an empty page at the start of the room without asking again", async () => {
    const { server, sync } = setup();
    server.write(1, 2, 3);
    await sync.sync(ROOM);
    const requests = server.requests.length;

    const page = await sync.olderPage(ROOM, idOf(1), undefined);

    expect(page).toEqual([]);
    expect(server.requests.length).toBe(requests);
  });
});

describe("history islands", () => {
  it("stores an around window apart from the tail and merges them when a newer page touches both", async () => {
    const { server, cache, sync } = setup();
    server.write(...range(1, 300));
    await sync.sync(ROOM);

    const window = await sync.openAround(ROOM, idOf(50));

    expect(numbers(window)).toEqual(range(25, 75).reverse());
    expect(numbers(await cache.newest(ROOM, 5))).toEqual([300, 299, 298, 297, 296]);
    const older = await cache.olderThan(ROOM, idOf(260), 1000);
    expect(numbers(older ?? []).at(-1)).toBe(251);
    expect(older?.some((row) => row.createdAt === 75)).toBe(false);

    await sync.newerPage(ROOM, idOf(75));

    const stored = await cache.newest(ROOM, 1000);
    const storedIds = stored.map((row) => row.id);
    expect(new Set(storedIds).size).toBe(storedIds.length);
    expect(stored).toHaveLength(276);
    expect(numbers(stored)[0]).toBe(300);
    expect(numbers(stored).at(-1)).toBe(25);
  });

  it("keeps delta sync on the live tail while an island is stored", async () => {
    const { server, cache, sync } = setup();
    server.write(...range(1, 300));
    await sync.sync(ROOM);
    await sync.openAround(ROOM, idOf(50));
    server.write(301, 302);

    await sync.sync(ROOM);

    expect(server.requests.at(-1)).toEqual({ after: idOf(300) });
    expect(numbers(await cache.newest(ROOM, 4))).toEqual([302, 301, 300, 299]);
    const again = await sync.openAround(ROOM, idOf(50));
    expect(again.some((row) => row.id === idOf(50))).toBe(true);
    expect(server.requests.filter((cursor) => "around" in cursor)).toHaveLength(1);
  });

  it("keeps an around island inside the room cap and drops oldest tail rows instead", async () => {
    const { server, cache, sync } = setup({ perRoom: 80, total: 10_000 });
    server.write(...range(1, 200));
    await sync.sync(ROOM);
    await sync.openAround(ROOM, idOf(40));

    const older = await cache.olderThan(ROOM, idOf(40), 1000);
    const newer = await cache.newerThan(ROOM, idOf(40), 1000);
    const tail = await cache.newest(ROOM, 1000);
    const islandIds = new Set([idOf(40), ...(older ?? []).map((row) => row.id), ...(newer ?? []).map((row) => row.id)]);
    const tailIds = new Set(tail.map((row) => row.id));
    expect(islandIds.size + tailIds.size).toBe(80);
    expect([...islandIds].some((id) => tailIds.has(id))).toBe(false);
    expect(numbers(tail)[0]).toBe(200);
    expect(islandIds.has(idOf(40))).toBe(true);

    await sync.openAround(ROOM, idOf(40));
    expect(server.requests.filter((cursor) => "around" in cursor)).toHaveLength(1);
  });
});

describe("cache limits", () => {
  it("keeps only the newest messages of a room beyond its cap", async () => {
    const { cache } = setup({ perRoom: 3, total: 100 });

    await cache.write(ROOM, { upserts: range(1, 5).map((n) => message(n)), reachedStart: true });

    expect(numbers(await cache.newest(ROOM, 10))).toEqual([5, 4, 3]);
    expect((await cache.meta(ROOM))?.reachedStart).toBe(false);
  });

  it("evicts the least recently opened rooms beyond the total budget, never an open one", async () => {
    const { cache } = setup({ perRoom: 100, total: 6 });
    const rooms = ["00000000-0000-4000-8000-0000000000c1", "00000000-0000-4000-8000-0000000000c2", "00000000-0000-4000-8000-0000000000c3"];
    for (const [index, roomId] of rooms.entries()) {
      clock = 10 + index;
      await cache.touch(roomId);
      await cache.write(roomId, { upserts: range(1, 3).map((n) => message(n + index * 10, { roomId })) });
    }

    // The oldest room is open in a tab, so the next oldest goes first.
    await cache.enforceBudget(new Set([rooms[0] ?? ""]));

    expect(await cache.newest(rooms[0] ?? "", 10)).toHaveLength(3);
    expect(await cache.newest(rooms[1] ?? "", 10)).toHaveLength(0);
    expect(await cache.newest(rooms[2] ?? "", 10)).toHaveLength(3);
  });
});
