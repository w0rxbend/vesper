import { ApiError } from "../api/http.ts";
import type { MessageCursor } from "../api/client.ts";
import type { Message, MessageWindow } from "../api/schemas.ts";
import { isNewer, type MessageCache, type RoomWrite } from "../store/messageCache.ts";

/** The server's page size for the newest page and for `before` pages. */
export const SERVER_PAGE = 50;
/** Rows the log query reads from the cache per page. */
export const LOG_PAGE = 100;
/** Messages on each side of an `around` window, not counting the anchor. */
const AROUND_RADIUS = 25;
/** Server requests per older page: enough to fill LOG_PAGE from SERVER_PAGE pages. */
const OLDER_ROUNDS = Math.ceil(LOG_PAGE / SERVER_PAGE);
/** Delta requests per sync before giving up and starting the room over from the newest page. */
export const MAX_DELTA_ROUNDS = 10;
/** The server keeps deletion tombstones for 30 days; a cache last synced longer ago than this starts over. */
export const TOMBSTONE_SAFE_MS = 25 * 24 * 60 * 60 * 1000;

export type FetchMessages = (roomId: string, cursor: MessageCursor, signal?: AbortSignal) => Promise<MessageWindow>;

type DeltaStep = { readonly done: true } | { readonly done: false; readonly after: string };
type OlderRequest = { readonly beforeId: string; readonly anchor: string };

/**
 * Keeps each room's stored log in step with the server.
 *
 * The live tail is one gap-free block that ends at the newest message read over HTTP
 * (`syncedThrough`). An `around` window may sit apart from that tail. A later page that shares
 * an id joins the blocks, with no duplicate ids. Socket frames are stored as they arrive but
 * never move `syncedThrough`, so a frame after a gap cannot hide the gap.
 */
export class RoomSync {
  private readonly cache: MessageCache;
  private readonly fetchMessages: FetchMessages;
  private readonly now: () => number;
  private readonly running = new Map<string, Promise<void>>();

  constructor(cache: MessageCache, fetchMessages: FetchMessages, now = Date.now) {
    this.cache = cache;
    this.fetchMessages = fetchMessages;
    this.now = now;
  }

  /** Brings the room's stored log up to date. Concurrent calls for one room share one run. */
  sync(roomId: string): Promise<void> {
    const current = this.running.get(roomId);
    if (current !== undefined) return current;
    const run = this.syncOnce(roomId).finally(() => this.running.delete(roomId));
    this.running.set(roomId, run);
    return run;
  }

  /** The first page of the log query, newest first. Stored when present, otherwise the server's newest page. */
  async firstPage(roomId: string): Promise<{ readonly page: Message[]; readonly fromCache: boolean }> {
    await this.cache.touch(roomId);
    const cached = await this.cache.newest(roomId, LOG_PAGE);
    if (cached.length > 0) return { page: cached, fromCache: true };
    await this.sync(roomId);
    return { page: await this.cache.newest(roomId, LOG_PAGE), fromCache: false };
  }

  /**
   * The page older than `beforeId`, newest first. It reads the cache first and asks the server
   * only for what is not stored. An empty page means the start of the room.
   */
  async olderPage(roomId: string, beforeId: string, signal?: AbortSignal): Promise<Message[]> {
    const cached = await this.cache.olderThan(roomId, beforeId, LOG_PAGE);
    if (cached === null) return (await this.fetchMessages(roomId, { before: beforeId }, signal)).messages;
    let page = cached;
    for (let round = 0; round < OLDER_ROUNDS && page.length < LOG_PAGE; round += 1) {
      const anchor = page[page.length - 1]?.id ?? beforeId;
      if (await this.cache.atStart(roomId, anchor)) break;
      page = await this.storeOlder(roomId, { beforeId, anchor }, signal, page);
    }
    return page;
  }

  /**
   * The anchor with up to 25 messages on each side, newest first. A stored window is reused.
   * `hasNewer: false` means this window includes the room's newest message.
   */
  async openAround(roomId: string, messageId: string, signal?: AbortSignal): Promise<Message[]> {
    const cached = await this.cache.around(roomId, messageId, AROUND_RADIUS);
    if (cached !== null) return cached;
    const window = await this.fetchMessages(roomId, { around: messageId }, signal);
    await this.cache.write(roomId, aroundWrite(window));
    return window.messages;
  }

  /** The next page newer than `afterId`, newest first. A full cached page is not fetched again. */
  async newerPage(roomId: string, afterId: string, signal?: AbortSignal): Promise<Message[]> {
    const cached = await this.cache.newerThan(roomId, afterId, LOG_PAGE);
    if (cached !== null && cached.length > 0) return cached;
    if (await this.cache.sealed(roomId, afterId)) return [];
    const page = await this.fetchMessages(roomId, { after: afterId }, signal);
    await this.cache.write(roomId, newerWrite(afterId, page));
    return (await this.cache.newerThan(roomId, afterId, LOG_PAGE)) ?? page.messages;
  }

  private async syncOnce(roomId: string): Promise<void> {
    const meta = await this.cache.meta(roomId);
    const mark = meta?.syncedThrough ?? null;
    if (mark === null || meta === undefined || this.now() - meta.syncedAt > TOMBSTONE_SAFE_MS) {
      await this.startOver(roomId);
      return;
    }
    let after = mark;
    for (let round = 0; round < MAX_DELTA_ROUNDS; round += 1) {
      const step = await this.deltaStep(roomId, after);
      if (step.done) return;
      after = step.after;
    }
    await this.startOver(roomId);
  }

  private async deltaStep(roomId: string, after: string): Promise<DeltaStep> {
    const delta = await this.fetchDelta(roomId, after);
    if (delta === null) return { done: true };
    if (delta.hasMore === null) {
      await this.mergeNewestPage(roomId, after, delta.messages);
      return { done: true };
    }
    const next = newestOf(delta.messages)?.id ?? after;
    await this.cache.write(roomId, await this.deltaWrite(roomId, after, delta, next));
    return delta.hasMore ? { done: false, after: next } : { done: true };
  }

  private async fetchDelta(roomId: string, after: string): Promise<MessageWindow | null> {
    try {
      return await this.fetchMessages(roomId, { after });
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        await this.startOver(roomId);
        return null;
      }
      throw error;
    }
  }

  /** Replaces the stored log with the server's newest page. */
  private async startOver(roomId: string): Promise<void> {
    const page = await this.fetchMessages(roomId, {});
    await this.cache.write(roomId, {
      reset: true,
      upserts: page.messages,
      authoritative: true,
      syncedThrough: newestOf(page.messages)?.id ?? null,
      reachedStart: page.messages.length < SERVER_PAGE,
    });
  }

  /**
   * A server without delta sync ignores `after` and returns its newest page. When that page
   * reaches the stored mark the two join without a gap; otherwise the log starts over from it.
   */
  private async mergeNewestPage(roomId: string, mark: string, page: readonly Message[]): Promise<void> {
    if (!page.some((message) => message.id === mark)) {
      await this.cache.write(roomId, {
        reset: true,
        upserts: page,
        authoritative: true,
        syncedThrough: newestOf(page)?.id ?? null,
        reachedStart: page.length < SERVER_PAGE,
      });
      return;
    }
    await this.cache.write(roomId, await this.joinedWrite(roomId, page, mark));
  }

  private async storeOlder(
    roomId: string,
    request: OlderRequest,
    signal: AbortSignal | undefined,
    fallback: Message[],
  ): Promise<Message[]> {
    const older = await this.fetchMessages(roomId, { before: request.anchor }, signal);
    await this.cache.write(roomId, await this.olderWrite(roomId, request.anchor, older));
    return (await this.cache.olderThan(roomId, request.beforeId, LOG_PAGE)) ?? fallback;
  }

  private async olderWrite(roomId: string, anchor: string, older: MessageWindow): Promise<RoomWrite> {
    const base: RoomWrite = { upserts: older.messages, authoritative: true };
    const blocks = (await this.cache.meta(roomId))?.blocks;
    const reachedStart = older.messages.length < SERVER_PAGE;
    if (blocks === undefined || blocks.length === 0) return { ...base, reachedStart };
    const ids = [...older.messages].reverse().map((message) => message.id);
    return { ...base, span: { ids: [...ids, anchor], reachedStart, reachedEnd: false } };
  }

  private async deltaWrite(
    roomId: string,
    cursor: string,
    delta: MessageWindow,
    syncedThrough: string,
  ): Promise<RoomWrite> {
    const write: RoomWrite = {
      upserts: delta.messages,
      deletedIds: delta.deletedIds,
      authoritative: true,
      syncedThrough,
    };
    const blocks = (await this.cache.meta(roomId))?.blocks;
    if (blocks === undefined || blocks.length === 0) return write;
    const ids = [cursor, ...delta.messages.map((message) => message.id)];
    return { ...write, span: { ids, reachedStart: false, reachedEnd: delta.hasMore === false } };
  }

  private async joinedWrite(roomId: string, page: readonly Message[], mark: string): Promise<RoomWrite> {
    const write: RoomWrite = { upserts: page, authoritative: true, syncedThrough: newestOf(page)?.id ?? mark };
    const blocks = (await this.cache.meta(roomId))?.blocks;
    if (blocks === undefined || blocks.length === 0) return write;
    const span = {
      ids: [...page].reverse().map((message) => message.id),
      reachedStart: page.length < SERVER_PAGE,
      reachedEnd: true,
    };
    return { ...write, span };
  }
}

function aroundWrite(window: MessageWindow): RoomWrite {
  const newestId = window.messages[0]?.id;
  const write: RoomWrite = {
    upserts: window.messages,
    authoritative: true,
    span: {
      ids: [...window.messages].reverse().map((message) => message.id),
      reachedStart: window.hasOlder === false,
      reachedEnd: window.hasNewer === false,
    },
  };
  if (window.hasNewer !== false || newestId === undefined) return write;
  return { ...write, syncedThrough: newestId };
}

function newerWrite(afterId: string, page: MessageWindow): RoomWrite {
  const newest = newestOf(page.messages);
  const caughtUp = page.hasMore === false;
  const write: RoomWrite = {
    upserts: page.messages,
    deletedIds: page.deletedIds,
    authoritative: true,
    span: { ids: [afterId, ...page.messages.map((message) => message.id)], reachedStart: false, reachedEnd: caughtUp },
  };
  if (!caughtUp || newest === undefined) return write;
  return { ...write, syncedThrough: newest.id };
}

/**
 * Pages arrive newest first (newest page, `before`, `around`) or oldest first (`after`), so compare
 * times, not positions. Ties break on the id, the same order the cache index uses.
 */
function newestOf(messages: readonly Message[]): Message | undefined {
  let newest: Message | undefined;
  for (const message of messages) {
    if (newest === undefined || isNewer(message, newest)) newest = message;
  }
  return newest;
}
