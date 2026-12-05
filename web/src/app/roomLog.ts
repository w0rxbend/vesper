import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { queryKeys, type MessagePage } from "../lib/api/client.ts";
import type { Message, MessageFile } from "../lib/api/schemas.ts";
import { isNewer, mergeFrame, type MessageCache } from "../lib/store/messageCache.ts";
import { LOG_PAGE } from "../lib/sync/roomSync.ts";

/*
  The room log query holds pages read from IndexedDB, newest first. These helpers change the
  loaded pages directly so a change shows at once; whoever calls them has already written the same
  change to IndexedDB (the socket leader for frames, the outbox for sends, the action for deletes),
  so a later re-read from the cache agrees with what is shown.
*/

export type LogData = InfiniteData<MessagePage, string | null>;

function updateLog(client: QueryClient, roomId: string, change: (data: LogData) => LogData): void {
  client.setQueryData<LogData>(queryKeys.messages(roomId), (data) => (data === undefined ? data : change(data)));
}

/** Inserts a message into the newest page, or merges it into the loaded copy. */
export function putInLog(client: QueryClient, message: Message): void {
  updateLog(client, message.roomId, (data) => {
    const known = data.pages.some((page) => page.some((row) => row.id === message.id));
    if (known) {
      return { ...data, pages: data.pages.map((page) => page.map((row) => (row.id === message.id ? mergeFrame(row, message) : row))) };
    }
    const [newest = [], ...older] = data.pages;
    return { ...data, pages: [[message, ...newest], ...older] };
  });
}

export function patchInLog(client: QueryClient, roomId: string, messageId: string, change: (message: Message) => Message): void {
  updateLog(client, roomId, (data) => ({
    ...data,
    pages: data.pages.map((page) => page.map((row) => (row.id === messageId ? change(row) : row))),
  }));
}

export function attachInLog(client: QueryClient, roomId: string, messageId: string, file: MessageFile): void {
  patchInLog(client, roomId, messageId, (row) => (row.files.some((known) => known.id === file.id) ? row : { ...row, files: [...row.files, file] }));
}

export function dropFromLog(client: QueryClient, roomId: string, messageId: string): void {
  updateLog(client, roomId, (data) => ({ ...data, pages: data.pages.map((page) => page.filter((row) => row.id !== messageId)) }));
}

/**
 * Re-reads the loaded part of the log from IndexedDB after a sync wrote to it: new messages,
 * deletions, and edits all show. Messages shown but not yet stored (a frame that raced the read)
 * stay at the top.
 */
export async function refreshLogFromCache(client: QueryClient, cache: MessageCache, roomId: string): Promise<void> {
  const key = queryKeys.messages(roomId);
  const before = client.getQueryData<LogData>(key);
  if (before === undefined) return;
  const oldest = before.pages.flat().at(-1);
  const rows = oldest === undefined ? await cache.newest(roomId, LOG_PAGE) : await cache.downTo(roomId, oldest);
  const current = client.getQueryData<LogData>(key);
  if (current === undefined) return;
  const stored = new Set(rows.map((row) => row.id));
  const newestStored = rows[0];
  const racing = current.pages.flat().filter((row) => !stored.has(row.id) && newestStored !== undefined && isNewer(row, newestStored));
  client.setQueryData<LogData>(key, paginate([...racing, ...rows]));
}

/** Splits rows (newest first) into LOG_PAGE pages with the page params the log query would have used. */
function paginate(rows: readonly Message[]): LogData {
  const pages: Message[][] = [];
  for (let start = 0; start < rows.length; start += LOG_PAGE) pages.push(rows.slice(start, start + LOG_PAGE));
  if (pages.length === 0) pages.push([]);
  const pageParams = pages.map((_, index) => (index === 0 ? null : (pages[index - 1]?.at(-1)?.id ?? null)));
  return { pages, pageParams };
}
