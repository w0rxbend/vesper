import type { Message, MessageFile } from "../api/schemas.ts";
import { whenOpen, type CachedMessage, type RoomMeta, type VesperDb } from "./db.ts";

/** Stored messages per room; the oldest beyond this are dropped. */
export const ROOM_MESSAGE_CAP = 5_000;
/** Stored messages across all rooms; the least recently opened rooms are dropped beyond this. */
export const TOTAL_MESSAGE_BUDGET = 60_000;

export type CacheLimits = { readonly perRoom: number; readonly total: number };

/** One write to a room's stored log, applied in a single transaction. */
export type RoomWrite = {
  /** Messages to insert or replace. */
  readonly upserts?: readonly Message[];
  /** Messages removed on the server. */
  readonly deletedIds?: readonly string[];
  /**
   * HTTP pages are the server's full copy and replace stored rows. Socket frames carry no files,
   * so they keep files and a deletion request already stored.
   */
  readonly authoritative?: boolean;
  /** Drop the room's stored log first (the cache fell too far behind to patch). */
  readonly reset?: boolean;
  readonly syncedThrough?: string | null;
  readonly reachedStart?: boolean;
};

const LOWEST = -Infinity;
/** Arrays sort after every number and string in IndexedDB, so this closes a [roomId, at, id] range. */
const HIGHEST: [] = [];

function roomRange(roomId: string): IDBKeyRange {
  return IDBKeyRange.bound([roomId, LOWEST], [roomId, HIGHEST]);
}

function stored(message: Message): CachedMessage {
  return { ...message, at: message.createdAt ?? 0 };
}

function plain(row: CachedMessage): Message {
  const { at: _at, ...message } = row;
  return message;
}

/** Log order: creation time, then id, the same order as the byRoom index. */
export function isNewer(a: Message, b: Message): boolean {
  const at = a.createdAt ?? 0;
  const bt = b.createdAt ?? 0;
  return at > bt || (at === bt && a.id > b.id);
}

/** Keeps what a frame cannot carry: its files and a pending deletion request. */
export function mergeFrame(existing: Message, incoming: Message): Message {
  return {
    ...incoming,
    files: incoming.files.length > 0 ? incoming.files : existing.files,
    deletionRequest: incoming.deletionRequest ?? existing.deletionRequest,
  };
}

/**
 * The per-room message log in IndexedDB. Reads come back newest first, like the server's pages.
 * Every method tolerates a database closed by a sign-out in another tab: reads give nothing and
 * writes are dropped, because the account's data is being deleted anyway.
 */
export class MessageCache {
  private readonly db: VesperDb;
  private readonly limits: CacheLimits;
  private readonly now: () => number;

  constructor(db: VesperDb, limits: CacheLimits = { perRoom: ROOM_MESSAGE_CAP, total: TOTAL_MESSAGE_BUDGET }, now = Date.now) {
    this.db = db;
    this.limits = limits;
    this.now = now;
  }

  /** The newest `limit` messages of the room, newest first. */
  async newest(roomId: string, limit: number): Promise<Message[]> {
    return whenOpenEmpty(async () => {
      const index = this.db.transaction("messages").store.index("byRoom");
      return collect(await index.openCursor(roomRange(roomId), "prev"), limit);
    });
  }

  /**
   * Up to `limit` messages older than `messageId`, newest first. Null when that message is not
   * stored, so the caller cannot tell where the stored log continues.
   */
  async olderThan(roomId: string, messageId: string, limit: number): Promise<Message[] | null> {
    return whenOpen(null, async () => {
      const transaction = this.db.transaction("messages");
      const anchor = await transaction.store.get(messageId);
      if (anchor === undefined || anchor.roomId !== roomId) return null;
      const range = IDBKeyRange.bound([roomId, LOWEST], [roomId, anchor.at, anchor.id], false, true);
      return collect(await transaction.store.index("byRoom").openCursor(range, "prev"), limit);
    });
  }

  /** Every stored message from the newest down to `oldest` (inclusive), newest first. */
  async downTo(roomId: string, oldest: Message): Promise<Message[]> {
    return whenOpenEmpty(async () => {
      const range = IDBKeyRange.bound([roomId, oldest.createdAt ?? 0, oldest.id], [roomId, HIGHEST]);
      const rows = await this.db.transaction("messages").store.index("byRoom").getAll(range);
      return rows.reverse().map(plain);
    });
  }

  async meta(roomId: string): Promise<RoomMeta | undefined> {
    return whenOpen(undefined, () => this.db.get("rooms", roomId));
  }

  /** Marks the room as just opened, so budget eviction keeps it. */
  async touch(roomId: string): Promise<void> {
    await whenOpen(undefined, async () => {
      const transaction = this.db.transaction("rooms", "readwrite");
      const meta = (await transaction.store.get(roomId)) ?? emptyMeta(roomId);
      await transaction.store.put({ ...meta, lastAccess: this.now() });
      await transaction.done;
    });
  }

  /** Applies one write and trims the room to its cap, in one transaction. */
  async write(roomId: string, change: RoomWrite): Promise<void> {
    await whenOpen(undefined, async () => {
      const transaction = this.db.transaction(["messages", "rooms"], "readwrite");
      const messages = transaction.objectStore("messages");
      const rooms = transaction.objectStore("rooms");
      let meta = (await rooms.get(roomId)) ?? emptyMeta(roomId);
      if (change.reset === true) {
        await deleteRange(await messages.index("byRoom").openCursor(roomRange(roomId)), Number.POSITIVE_INFINITY);
        meta = { ...emptyMeta(roomId), lastAccess: meta.lastAccess };
      }
      for (const message of change.upserts ?? []) {
        if (message.roomId !== roomId) continue;
        const existing = change.authoritative === true ? undefined : await messages.get(message.id);
        await messages.put(stored(existing === undefined ? message : mergeFrame(plain(existing), message)));
      }
      for (const messageId of change.deletedIds ?? []) {
        const existing = await messages.get(messageId);
        if (existing?.roomId === roomId) await messages.delete(messageId);
      }
      if (change.syncedThrough !== undefined) meta = { ...meta, syncedThrough: change.syncedThrough, syncedAt: this.now() };
      if (change.reachedStart !== undefined) meta = { ...meta, reachedStart: change.reachedStart };
      const excess = (await messages.index("byRoom").count(roomRange(roomId))) - this.limits.perRoom;
      if (excess > 0) {
        await deleteRange(await messages.index("byRoom").openCursor(roomRange(roomId), "next"), excess);
        meta = { ...meta, reachedStart: false };
      }
      await rooms.put(meta);
      await transaction.done;
    });
  }

  /** Changes one stored message, if it is stored. */
  async patch(messageId: string, change: (message: Message) => Message): Promise<void> {
    await whenOpen(undefined, async () => {
      const transaction = this.db.transaction("messages", "readwrite");
      const existing = await transaction.store.get(messageId);
      if (existing !== undefined) await transaction.store.put(stored(change(plain(existing))));
      await transaction.done;
    });
  }

  async attachFile(messageId: string, file: MessageFile): Promise<void> {
    await this.patch(messageId, (message) =>
      message.files.some((known) => known.id === file.id) ? message : { ...message, files: [...message.files, file] },
    );
  }

  /** Drops every stored message of a room and what is known about it. */
  async forgetRoom(roomId: string): Promise<void> {
    await whenOpen(undefined, async () => {
      const transaction = this.db.transaction(["messages", "rooms"], "readwrite");
      await deleteRange(await transaction.objectStore("messages").index("byRoom").openCursor(roomRange(roomId)), Number.POSITIVE_INFINITY);
      await transaction.objectStore("rooms").delete(roomId);
      await transaction.done;
    });
  }

  /**
   * Keeps the total stored messages within budget by dropping whole rooms, least recently opened
   * first. Rooms in `keep` (open in this tab) are never dropped.
   */
  async enforceBudget(keep: ReadonlySet<string>): Promise<void> {
    const sizes = await whenOpen<{ meta: RoomMeta; count: number }[]>([], async () => {
      const transaction = this.db.transaction(["messages", "rooms"]);
      const metas = await transaction.objectStore("rooms").getAll();
      const index = transaction.objectStore("messages").index("byRoom");
      return Promise.all(metas.map(async (meta) => ({ meta, count: await index.count(roomRange(meta.roomId)) })));
    });
    let total = sizes.reduce((sum, room) => sum + room.count, 0);
    const oldestFirst = sizes.filter((room) => !keep.has(room.meta.roomId)).sort((a, b) => a.meta.lastAccess - b.meta.lastAccess);
    for (const room of oldestFirst) {
      if (total <= this.limits.total) return;
      await this.forgetRoom(room.meta.roomId);
      total -= room.count;
    }
  }
}

function emptyMeta(roomId: string): RoomMeta {
  return { roomId, lastAccess: 0, syncedThrough: null, syncedAt: 0, reachedStart: false };
}

type ReadCursor<Value> = { readonly value: Value; continue(): Promise<ReadCursor<Value> | null> };
type DeleteCursor = { delete(): Promise<void>; continue(): Promise<DeleteCursor | null> };

async function collect(start: ReadCursor<CachedMessage> | null, limit: number): Promise<Message[]> {
  const rows: Message[] = [];
  let cursor = start;
  while (cursor !== null && rows.length < limit) {
    rows.push(plain(cursor.value));
    cursor = await cursor.continue();
  }
  return rows;
}

async function deleteRange(start: DeleteCursor | null, count: number): Promise<void> {
  let cursor = start;
  let deleted = 0;
  while (cursor !== null && deleted < count) {
    await cursor.delete();
    deleted += 1;
    cursor = await cursor.continue();
  }
}

function whenOpenEmpty(run: () => Promise<Message[]>): Promise<Message[]> {
  return whenOpen<Message[]>([], run);
}
