import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { reportBackground, useAccountData } from "../../app/accountData.tsx";
import { queryKeys, type MessagePage } from "../../lib/api/client.ts";
import type { Message } from "../../lib/api/schemas.ts";
import type { OutboxEntry } from "../../lib/store/db.ts";

/**
 * The room log, oldest first. It paints from IndexedDB at once and then delta-syncs with the
 * server in the background; older pages come from the cache first and from the server only for
 * what is not stored. An empty page marks the start of the room.
 */
export function useRoomMessages(roomId: string) {
  const data = useAccountData();
  useEffect(() => {
    data.openRooms.add(roomId);
    return () => {
      data.openRooms.delete(roomId);
    };
  }, [data, roomId]);

  const query = useInfiniteQuery({
    queryKey: queryKeys.messages(roomId),
    queryFn: async ({ pageParam, signal }): Promise<MessagePage> => {
      if (pageParam !== null) return data.sync.olderPage(roomId, pageParam, signal);
      const first = await data.sync.firstPage(roomId);
      if (first.fromCache) data.revalidateRoom(roomId).catch(reportBackground);
      return first.page;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page: MessagePage) => page.at(-1)?.id,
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

export type PendingSend = {
  readonly clientMessageId: string;
  readonly body: string;
  readonly files: readonly File[];
  /** queued: waiting for the connection (error says so after a failed attempt). */
  readonly status: "queued" | "sending" | "uploading" | "failed";
  readonly error: string | null;
};

function pendingOf(entry: OutboxEntry): PendingSend {
  return { clientMessageId: entry.clientMessageId, body: entry.body, files: entry.files, status: entry.state, error: entry.error };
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
      data.outbox.add(roomId, body, files).catch(reportBackground);
    },
    [data, roomId],
  );
  const retry = useCallback((clientMessageId: string) => void data.outbox.retry(clientMessageId).catch(reportBackground), [data]);
  const discard = useCallback((clientMessageId: string) => void data.outbox.discard(clientMessageId).catch(reportBackground), [data]);
  const clearUploadErrors = useCallback(() => setUploadErrors([]), []);

  return { pending, uploadErrors, send, retry, discard, clearUploadErrors };
}

/** The body sent for a message that is only files: the file names. The log hides it under the files. */
export function attachmentCaption(names: readonly string[]): string {
  return names.join(", ");
}
