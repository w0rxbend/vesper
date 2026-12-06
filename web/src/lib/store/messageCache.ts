import type { IDBPObjectStore } from "idb";
import type { Message, MessageFile } from "../api/schemas.ts";
import { whenOpen, type CachedMessage, type RoomMeta, type VesperDb, type VesperSchema } from "./db.ts";
import {
  closeDeletions,
  evictOldest,
  evictionId,
  isSealed,
  mergeSpan,
  sliceAround,
  sliceDownTo,
  sliceNewer,
  sliceNewest,
  sliceOlder,
  tailBlock,
  type HistoryBlock,
} from "./historyBlocks.ts";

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
  /** Oldest-first ids of one server page, including the cursor, so islands join instead of hiding a hole. */
  readonly span?: HistoryBlock;
};

const LOWEST = -Infinity;
/** Arrays sort after every number and string in IndexedDB, so this closes a [roomId, at, id] range. */
const HIGHEST: [] = [];

type Messages = IDBPObjectStore<VesperSchema, ["messages", "rooms"], "messages", "readwrite">;
type ReadableMessages = IDBPObjectStore<VesperSchema, ["messages", "rooms"], "messages", "readonly">;
type Rooms = IDBPObjectStore<VesperSchema, ["messages", "rooms"], "rooms", "readwrite">;
type TrimRequest = { readonly roomId: string; readonly excess: number; readonly protectedIds: ReadonlySet<string> };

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
 *
 * With no `blocks`, the rows are one gap-free log. A span write records separate blocks so an
 * around window can sit apart from the live tail until a later page touches both.
 */
export class MessageCache {
  private readonly db: VesperDb;
  private readonly limits: CacheLimits;
  private readonly now: () => number;

  constructor(
    db: VesperDb,
    limits: CacheLimits = { perRoom: ROOM_MESSAGE_CAP, total: TOTAL_MESSAGE_BUDGET },
    now = Date.now,
  ) {
    this.db = db;
    this.limits = limits;
    this.now = now;
  }

  /** The newest `limit` messages of the live tail, newest first. */
  async newest(roomId: string, limit: number): Promise<Message[]> {
    return whenOpenEmpty(async () => {
      const transaction = this.db.transaction(["messages", "rooms"]);
      const messages = transaction.objectStore("messages");
      const meta = await transaction.objectStore("rooms").get(roomId);
      const tail = liveIds(meta, limit);
      if (tail === null) return collect(await messages.index("byRoom").openCursor(roomRange(roomId), "prev"), limit);
      return loadPlain(messages, tail);
    });
  }

  /**
   * Up to `limit` messages older than `messageId`, newest first, inside that message's block.
   * Null when that message is not stored. Empty when it is stored in a gap between blocks.
   */
  async olderThan(roomId: string, messageId: string, limit: number): Promise<Message[] | null> {
    return whenOpen(null, async () => {
      const transaction = this.db.transaction(["messages", "rooms"]);
      const messages = transaction.objectStore("messages");
      const anchor = await messages.get(messageId);
      if (anchor === undefined || anchor.roomId !== roomId) return null;
      const blocks = (await transaction.objectStore("rooms").get(roomId))?.blocks;
      if (blocks === undefined || blocks.length === 0) return olderByIndex(messages, anchor, limit);
      const block = blocks.find((item) => item.ids.includes(messageId));
      if (block === undefined) return [];
      return loadPlain(messages, sliceOlder(block.ids, messageId, limit) ?? []);
    });
  }

  /** Up to `limit` messages newer than `messageId` inside its block, nearest first then newest first. */
  async newerThan(roomId: string, messageId: string, limit: number): Promise<Message[] | null> {
    return whenOpen(null, async () => {
      const transaction = this.db.transaction(["messages", "rooms"]);
      const messages = transaction.objectStore("messages");
      const anchor = await messages.get(messageId);
      if (anchor === undefined || anchor.roomId !== roomId) return null;
      const blocks = (await transaction.objectStore("rooms").get(roomId))?.blocks;
      if (blocks === undefined || blocks.length === 0) return newerByIndex(messages, anchor, limit);
      const block = blocks.find((item) => item.ids.includes(messageId));
      if (block === undefined) return [];
      return loadPlain(messages, sliceNewer(block.ids, messageId, limit) ?? []);
    });
  }

  /** The stored window around `messageId`, newest first. Null when a fetch is still required. */
  async around(roomId: string, messageId: string, radius: number): Promise<Message[] | null> {
    return whenOpen(null, async () => {
      const transaction = this.db.transaction(["messages", "rooms"]);
      const messages = transaction.objectStore("messages");
      const anchor = await messages.get(messageId);
      if (anchor === undefined || anchor.roomId !== roomId) return null;
      const meta = await transaction.objectStore("rooms").get(roomId);
      const ids = await blockIds(messages, meta, roomId, messageId);
      if (ids === null) return null;
      const window = sliceAround(ids, messageId, radius);
      if (window === null) return null;
      return loadPlain(messages, window);
    });
  }

  /** Every stored message in the room, oldest first, including history islands. */
  async storedInRoom(roomId: string): Promise<Message[]> {
    return whenOpenEmpty(async () => {
      const index = this.db.transaction("messages").store.index("byRoom");
      return (await index.getAll(roomRange(roomId))).map(plain);
    });
  }

  /** Every stored message from the newest of the anchor's block down to `oldest` (inclusive). */
  async downTo(roomId: string, oldest: Message): Promise<Message[]> {
    return whenOpenEmpty(async () => {
      const transaction = this.db.transaction(["messages", "rooms"]);
      const messages = transaction.objectStore("messages");
      const blocks = (await transaction.objectStore("rooms").get(roomId))?.blocks;
      if (blocks !== undefined && blocks.length > 0) return downToBlock(messages, blocks, oldest.id);
      const range = IDBKeyRange.bound([roomId, oldest.createdAt ?? 0, oldest.id], [roomId, HIGHEST]);
      const rows = await messages.index("byRoom").getAll(range);
      return rows.reverse().map(plain);
    });
  }

  async meta(roomId: string): Promise<RoomMeta | undefined> {
    return whenOpen(undefined, () => this.db.get("rooms", roomId));
  }

  /** True when `anchorId` is the oldest stored message of a block that reached the room's start. */
  async atStart(roomId: string, anchorId: string): Promise<boolean> {
    return whenOpen(false, async () => {
      const meta = await this.db.get("rooms", roomId);
      const blocks = meta?.blocks;
      if (blocks === undefined || blocks.length === 0) return meta?.reachedStart === true;
      const block = blocks.find((item) => item.ids.includes(anchorId));
      return block !== undefined && block.reachedStart && block.ids[0] === anchorId;
    });
  }

  /** True when nothing newer than `messageId` should be fetched for its block. */
  async sealed(roomId: string, messageId: string): Promise<boolean> {
    return whenOpen(false, async () => {
      const meta = await this.db.get("rooms", roomId);
      const block = meta?.blocks?.find((item) => item.ids.at(-1) === messageId);
      if (block === undefined || meta === undefined) return false;
      return isSealed(block, messageId, meta.syncedThrough);
    });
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
    await whenOpen(undefined, () => this.applyWrite(roomId, change));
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
      const index = transaction.objectStore("messages").index("byRoom");
      await deleteRange(await index.openCursor(roomRange(roomId)), Number.POSITIVE_INFINITY);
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
    const oldestFirst = sizes
      .filter((room) => !keep.has(room.meta.roomId))
      .sort((a, b) => a.meta.lastAccess - b.meta.lastAccess);
    for (const room of oldestFirst) {
      if (total <= this.limits.total) return;
      await this.forgetRoom(room.meta.roomId);
      total -= room.count;
    }
  }

  private async applyWrite(roomId: string, change: RoomWrite): Promise<void> {
    const transaction = this.db.transaction(["messages", "rooms"], "readwrite");
    const messages = transaction.objectStore("messages");
    const rooms = transaction.objectStore("rooms");
    await rooms.put(await this.nextMeta(messages, rooms, roomId, change));
    await transaction.done;
  }

  private async nextMeta(messages: Messages, rooms: Rooms, roomId: string, change: RoomWrite): Promise<RoomMeta> {
    let meta = (await rooms.get(roomId)) ?? emptyMeta(roomId);
    if (change.reset === true) meta = await this.resetRoom(messages, roomId, meta);
    const prior = await this.priorIds(messages, roomId, meta, change);
    await this.putUpserts(messages, roomId, change);
    await this.removeDeleted(messages, roomId, change.deletedIds ?? []);
    meta = cursorMeta(deletedMeta(spanMeta(meta, prior, change), change.deletedIds ?? []), change, this.now());
    const protectedIds = new Set(change.span?.ids ?? []);
    return this.trim(messages, meta, { roomId, excess: 0, protectedIds });
  }

  private async resetRoom(messages: Messages, roomId: string, meta: RoomMeta): Promise<RoomMeta> {
    const cursor = await messages.index("byRoom").openCursor(roomRange(roomId));
    await deleteRange(cursor, Number.POSITIVE_INFINITY);
    return { ...emptyMeta(roomId), lastAccess: meta.lastAccess };
  }

  private async priorIds(
    messages: Messages,
    roomId: string,
    meta: RoomMeta,
    change: RoomWrite,
  ): Promise<readonly string[] | null> {
    if (change.span === undefined || (meta.blocks !== undefined && meta.blocks.length > 0)) return null;
    const rows = await messages.index("byRoom").getAll(roomRange(roomId));
    return rows.map((row) => row.id);
  }

  private async putUpserts(messages: Messages, roomId: string, change: RoomWrite): Promise<void> {
    for (const message of change.upserts ?? []) {
      if (message.roomId !== roomId) continue;
      const existing = change.authoritative === true ? undefined : await messages.get(message.id);
      const row = existing === undefined ? message : mergeFrame(plain(existing), message);
      await messages.put(stored(row));
    }
  }

  private async removeDeleted(messages: Messages, roomId: string, ids: readonly string[]): Promise<void> {
    for (const messageId of ids) {
      const existing = await messages.get(messageId);
      if (existing?.roomId === roomId) await messages.delete(messageId);
    }
  }

  private async trim(messages: Messages, meta: RoomMeta, request: TrimRequest): Promise<RoomMeta> {
    const count = await messages.index("byRoom").count(roomRange(request.roomId));
    const excess = count - this.limits.perRoom;
    if (excess <= 0) return meta;
    if (meta.blocks === undefined || meta.blocks.length === 0) {
      return this.trimIndex(messages, request.roomId, meta, excess);
    }
    return this.trimBlocks(messages, meta, { ...request, excess });
  }

  private async trimIndex(messages: Messages, roomId: string, meta: RoomMeta, excess: number): Promise<RoomMeta> {
    const cursor = await messages.index("byRoom").openCursor(roomRange(roomId), "next");
    await deleteRange(cursor, excess);
    return { ...meta, reachedStart: false };
  }

  private async trimBlocks(messages: Messages, meta: RoomMeta, request: TrimRequest): Promise<RoomMeta> {
    let blocks = meta.blocks ?? [];
    let left = request.excess;
    while (left > 0) {
      const id = evictionId(blocks, meta.syncedThrough, request.protectedIds);
      if (id === null) break;
      const removed = await this.deleteRow(messages, request.roomId, id);
      blocks = evictOldest(blocks, id);
      if (removed) left -= 1;
    }
    if (left > 0) await this.deleteUntracked(messages, request.roomId, blocks, left);
    return finishTrim(meta, blocks);
  }

  private async deleteRow(messages: Messages, roomId: string, messageId: string): Promise<boolean> {
    const row = await messages.get(messageId);
    if (row === undefined || row.roomId !== roomId) return false;
    await messages.delete(messageId);
    return true;
  }

  private async deleteUntracked(
    messages: Messages,
    roomId: string,
    blocks: readonly HistoryBlock[],
    count: number,
  ): Promise<void> {
    const kept = new Set(blocks.flatMap((block) => block.ids));
    let cursor = await messages.index("byRoom").openCursor(roomRange(roomId), "next");
    let deleted = 0;
    while (cursor !== null && deleted < count) {
      if (!kept.has(cursor.value.id)) {
        await cursor.delete();
        deleted += 1;
      }
      cursor = await cursor.continue();
    }
  }
}

function emptyMeta(roomId: string): RoomMeta {
  return { roomId, lastAccess: 0, syncedThrough: null, syncedAt: 0, reachedStart: false };
}

function liveIds(meta: RoomMeta | undefined, limit: number): readonly string[] | null {
  const blocks = meta?.blocks;
  if (meta === undefined || blocks === undefined || blocks.length === 0 || meta.syncedThrough === null) return null;
  const tail = tailBlock(blocks, meta.syncedThrough);
  if (tail === undefined) return null;
  return sliceNewest(tail.ids, limit);
}

function spanMeta(meta: RoomMeta, prior: readonly string[] | null, change: RoomWrite): RoomMeta {
  if (change.span === undefined) return meta;
  return { ...meta, blocks: mergeSpan(baseBlocks(meta, prior), change.span) };
}

function baseBlocks(meta: RoomMeta, prior: readonly string[] | null): readonly HistoryBlock[] {
  if (meta.blocks !== undefined && meta.blocks.length > 0) return meta.blocks;
  if (prior === null || prior.length === 0) return [];
  const synced = meta.syncedThrough;
  return [{ ids: prior, reachedStart: meta.reachedStart, reachedEnd: synced !== null && prior.includes(synced) }];
}

function deletedMeta(meta: RoomMeta, deletedIds: readonly string[]): RoomMeta {
  if (deletedIds.length === 0 || meta.blocks === undefined) return meta;
  return { ...meta, blocks: closeDeletions(meta.blocks, new Set(deletedIds)) };
}

function cursorMeta(meta: RoomMeta, change: RoomWrite, now: number): RoomMeta {
  let next = meta;
  if (change.syncedThrough !== undefined) next = { ...next, syncedThrough: change.syncedThrough, syncedAt: now };
  if (change.reachedStart !== undefined && (next.blocks === undefined || next.blocks.length === 0)) {
    next = { ...next, reachedStart: change.reachedStart };
  }
  const tail = next.blocks === undefined ? undefined : tailBlock(next.blocks, next.syncedThrough);
  if (tail === undefined) return next;
  return { ...next, reachedStart: tail.reachedStart };
}

function finishTrim(meta: RoomMeta, blocks: readonly HistoryBlock[]): RoomMeta {
  const tail = tailBlock(blocks, meta.syncedThrough);
  const reachedStart = tail === undefined ? meta.reachedStart : tail.reachedStart;
  return { ...meta, blocks, reachedStart };
}

async function blockIds(
  messages: { index(name: "byRoom"): { getAll(range: IDBKeyRange): Promise<CachedMessage[]> } },
  meta: RoomMeta | undefined,
  roomId: string,
  messageId: string,
): Promise<readonly string[] | null> {
  const blocks = meta?.blocks;
  if (blocks !== undefined && blocks.length > 0) {
    return blocks.find((block) => block.ids.includes(messageId))?.ids ?? null;
  }
  const rows = await messages.index("byRoom").getAll(roomRange(roomId));
  return rows.map((row) => row.id);
}

async function olderByIndex(messages: ReadableMessages, anchor: CachedMessage, limit: number): Promise<Message[]> {
  const range = IDBKeyRange.bound([anchor.roomId, LOWEST], [anchor.roomId, anchor.at, anchor.id], false, true);
  return collect(await messages.index("byRoom").openCursor(range, "prev"), limit);
}

async function newerByIndex(messages: ReadableMessages, anchor: CachedMessage, limit: number): Promise<Message[]> {
  const range = IDBKeyRange.bound([anchor.roomId, anchor.at, anchor.id], [anchor.roomId, HIGHEST], true, false);
  const nearest = await collect(await messages.index("byRoom").openCursor(range, "next"), limit);
  return nearest.reverse();
}

async function downToBlock(
  messages: { get(id: string): Promise<CachedMessage | undefined> },
  blocks: readonly HistoryBlock[],
  messageId: string,
): Promise<Message[]> {
  const block = blocks.find((item) => item.ids.includes(messageId));
  if (block === undefined) return [];
  return loadPlain(messages, sliceDownTo(block.ids, messageId) ?? []);
}

async function loadPlain(
  store: { get(id: string): Promise<CachedMessage | undefined> },
  ids: readonly string[],
): Promise<Message[]> {
  const rows: Message[] = [];
  for (const id of ids) {
    const row = await store.get(id);
    if (row !== undefined) rows.push(plain(row));
  }
  return rows;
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
