import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { reportBackground, useAccountData, type AccountData } from "../../app/accountData.tsx";
import { queryKeys, type MessagePage } from "../../lib/api/client.ts";
import type { Message } from "../../lib/api/schemas.ts";
import type { OutboxAttachment, OutboxEntry } from "../../lib/store/db.ts";

/** Null is the first page. A string pages older. `{ after }` pages toward the present. */
export type LogCursor = string | { readonly after: string } | null;

type LogSource = {
  sync: {
    firstPage(roomId: string): Promise<{ readonly page: MessagePage; readonly fromCache: boolean }>;
    olderPage(roomId: string, beforeId: string, signal?: AbortSignal): Promise<MessagePage>;
    openAround(roomId: string, messageId: string, signal?: AbortSignal): Promise<MessagePage>;
    newerPage(roomId: string, afterId: string, signal?: AbortSignal): Promise<MessagePage>;
  };
  revalidateRoom(roomId: string): Promise<void>;
};

type PageRequest = {
  readonly source: LogSource;
  readonly roomId: string;
  readonly focusId: string | null;
  readonly page: LogCursor;
  readonly signal: AbortSignal | undefined;
};

/**
 * The room log, oldest first. It paints from IndexedDB at once and then delta-syncs with the
 * server in the background; older pages come from the cache first and from the server only for
 * what is not stored. An empty page marks the start of the room. `focusId` opens that message's
 * window instead of the live tail, on its own query so the tail stays intact.
 */
export function useRoomMessages(roomId: string, focusId: string | null) {
  const data = useAccountData();
  useEffect(() => {
    data.openRooms.add(roomId);
    return () => {
      data.openRooms.delete(roomId);
    };
  }, [data, roomId]);

  const query = useInfiniteQuery({
    queryKey: focusId === null ? queryKeys.messages(roomId) : [...queryKeys.messages(roomId), "at", focusId],
    queryFn: ({ pageParam, signal }) => loadMessagePage({ source: data, roomId, focusId, page: pageParam, signal }),
    initialPageParam: null as LogCursor,
    getNextPageParam: (page: MessagePage) => page.at(-1)?.id,
    getPreviousPageParam: (page: MessagePage) => previousCursor(focusId, page),
    staleTime: 30_000,
  });
  const messages = useMemo(() => {
    const seen = new Set<string>();
    const ordered: Message[] = [];
    for (const page of query.data?.pages ?? []) {
      for (const message of page) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        ordered.push(message);
      }
    }
    return ordered.reverse();
  }, [query.data]);
  return { ...query, messages };
}

function previousCursor(focusId: string | null, page: MessagePage): { readonly after: string } | undefined {
  if (focusId === null) return undefined;
  const newest = page[0]?.id;
  if (newest === undefined) return undefined;
  return { after: newest };
}

async function loadMessagePage(request: PageRequest): Promise<MessagePage> {
  const { source, roomId, focusId, page, signal } = request;
  if (page !== null && typeof page === "object") return source.sync.newerPage(roomId, page.after, signal);
  if (typeof page === "string") return source.sync.olderPage(roomId, page, signal);
  if (focusId !== null) return openFocused(source, roomId, focusId, signal);
  return openLatest(source, roomId);
}

async function openFocused(
  source: LogSource,
  roomId: string,
  focusId: string,
  signal: AbortSignal | undefined,
): Promise<MessagePage> {
  const messages = await source.sync.openAround(roomId, focusId, signal);
  source.revalidateRoom(roomId).catch(reportBackground);
  return messages;
}

async function openLatest(source: LogSource, roomId: string): Promise<MessagePage> {
  const first = await source.sync.firstPage(roomId);
  if (first.fromCache) source.revalidateRoom(roomId).catch(reportBackground);
  return first.page;
}

export type PendingSend = {
  readonly clientMessageId: string;
  readonly roomId: string;
  readonly body: string;
  readonly files: readonly OutboxAttachment[];
  /** queued: waiting for the connection (error says so after a failed attempt). */
  readonly status: "queued" | "sending" | "uploading" | "failed";
  readonly error: string | null;
};

function pendingOf(entry: OutboxEntry): PendingSend {
  return {
    clientMessageId: entry.clientMessageId,
    roomId: entry.roomId,
    body: entry.body,
    files: entry.files,
    status: entry.state,
    error: entry.error,
  };
}

/** This room's unsent messages from the outbox, kept current across tabs. */
export function useOutboxEntries(roomId: string): readonly OutboxEntry[] {
  const data = useAccountData();
  const [entries, setEntries] = useState<readonly OutboxEntry[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () => {
      data.outbox.list(roomId).then((list) => {
        if (alive) setEntries(list);
      }, reportBackground);
    };
    load();
    const unsubscribe = data.events.onOutboxChanged(load);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [data, roomId]);
  return entries;
}

/**
 * Sends messages with their files through the outbox. A message shows at once as pending, survives
 * a reload or going offline, and is retried with the same clientMessageId, so the server never
 * stores it twice.
 */
export function useSendQueue(roomId: string) {
  const data = useAccountData();
  const entries = useOutboxEntries(roomId);
  const pending = useMemo(() => entries.map(pendingOf), [entries]);
  const [uploadErrors, setUploadErrors] = useState<readonly string[]>([]);

  useEffect(
    () =>
      data.events.onUploadProblems((problemRoom, problems) => {
        if (problemRoom === roomId) setUploadErrors(problems);
      }),
    [data, roomId],
  );

  const send = useCallback(
    (body: string, files: readonly File[]) => {
      setUploadErrors([]);
      routeSend(data, roomId, body, files).catch(reportBackground);
    },
    [data, roomId],
  );
  const retry = useCallback((clientMessageId: string) => void data.outbox.retry(clientMessageId).catch(reportBackground), [data]);
  const discard = useCallback((clientMessageId: string) => void data.outbox.discard(clientMessageId).catch(reportBackground), [data]);
  const clearUploadErrors = useCallback(() => setUploadErrors([]), []);

  return { pending, uploadErrors, send, retry, discard, clearUploadErrors };
}

/** A picked file that matches an in-progress upload resumes it instead of sending a second copy. */
async function routeSend(data: AccountData, roomId: string, body: string, files: readonly File[]): Promise<void> {
  const fresh: File[] = [];
  for (const file of files) {
    const existing = await data.outbox.matching(roomId, file);
    if (existing === undefined) {
      fresh.push(file);
      continue;
    }
    data.uploads.hold(roomId, file);
    await data.outbox.retry(existing);
  }
  if (fresh.length === 0 && files.length > 0 && body === attachmentCaption(files.map((file) => file.name))) return;
  await data.outbox.add(roomId, body, fresh);
}

/** The body sent for a message that is only files: the file names. The log hides it under the files. */
export function attachmentCaption(names: readonly string[]): string {
  return names.join(", ");
}
