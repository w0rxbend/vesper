import { ApiError } from "../api/http.ts";
import type { MessageCursor } from "../api/client.ts";
import type { Message, MessageWindow } from "../api/schemas.ts";
import { isNewer, type MessageCache } from "../store/messageCache.ts";

/** The server's page size for the newest page and for `before` pages. */
export const SERVER_PAGE = 50;
/** Rows the log query reads from the cache per page. */
export const LOG_PAGE = 100;
/** Server requests per older page: enough to fill LOG_PAGE from SERVER_PAGE pages. */
const OLDER_ROUNDS = Math.ceil(LOG_PAGE / SERVER_PAGE);
/** Delta requests per sync before giving up and starting the room over from the newest page. */
export const MAX_DELTA_ROUNDS = 10;
/** The server keeps deletion tombstones for 30 days; a cache last synced longer ago than this starts over. */
export const TOMBSTONE_SAFE_MS = 25 * 24 * 60 * 60 * 1000;

export type FetchMessages = (roomId: string, cursor: MessageCursor, signal?: AbortSignal) => Promise<MessageWindow>;

/**
 * Keeps each room's stored log in step with the server.
 *
 * The stored log is one gap-free block that ends at the newest message the server returned over
 * HTTP (`syncedThrough`). Socket frames are stored as they arrive but never move that mark, so a
 * frame received after a gap can never hide the gap: the next delta sync asks for everything
 * after the mark and receives the frame's message again.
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

  /** The first page of the log query, newest first: the stored log, or the server's newest page when nothing is stored. */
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
    if (cached === null) {
      // The anchor is not stored (evicted while open): serve the server page without storing an island.
      return (await this.fetchMessages(roomId, { before: beforeId }, signal)).messages;
    }
    let page = cached;
    for (let round = 0; round < OLDER_ROUNDS && page.length < LOG_PAGE; round += 1) {
      if ((await this.cache.meta(roomId))?.reachedStart === true) break;
      const anchor = page[page.length - 1]?.id ?? beforeId;
      const older = await this.fetchMessages(roomId, { before: anchor }, signal);
      await this.cache.write(roomId, {
        upserts: older.messages,
        authoritative: true,
        reachedStart: older.messages.length < SERVER_PAGE,
      });
      page = (await this.cache.olderThan(roomId, beforeId, LOG_PAGE)) ?? page;
    }
    return page;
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
      let delta: MessageWindow;
      try {
        delta = await this.fetchMessages(roomId, { after });
      } catch (error) {
        // The mark itself was deleted (400) or the room is gone (404 is handled by the room query).
        if (error instanceof ApiError && error.status === 400) {
          await this.startOver(roomId);
          return;
        }
        throw error;
      }
      if (delta.hasMore === null) {
        await this.mergeNewestPage(roomId, after, delta.messages);
        return;
      }
      const newest = newestOf(delta.messages);
      after = newest?.id ?? after;
      await this.cache.write(roomId, {
        upserts: delta.messages,
        deletedIds: delta.deletedIds,
        authoritative: true,
        syncedThrough: after,
      });
      if (!delta.hasMore) return;
    }
    await this.startOver(roomId);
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
    await this.cache.write(roomId, { upserts: page, authoritative: true, syncedThrough: newestOf(page)?.id ?? mark });
  }
}

/**
 * Pages arrive newest first (newest page, `before`) or oldest first (`after`), so compare times,
 * not positions. Ties break on the id, the same order the cache index uses.
 */
function newestOf(messages: readonly Message[]): Message | undefined {
  let newest: Message | undefined;
  for (const message of messages) {
    if (newest === undefined || isNewer(message, newest)) newest = message;
  }
  return newest;
}

