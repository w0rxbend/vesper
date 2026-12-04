import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { attachFile, upsertMessage } from "../../app/socket.tsx";
import { api, queryKeys, type MessagePage } from "../../lib/api/client.ts";
import { ApiError, messageOf } from "../../lib/api/http.ts";
import type { Message } from "../../lib/api/schemas.ts";

const PAGE_SIZE = 50;

/** The room log, oldest first, loading older pages on demand. Pages arrive newest first from the server. */
export function useRoomMessages(roomId: string) {
  const query = useInfiniteQuery({
    queryKey: queryKeys.messages(roomId),
    queryFn: ({ pageParam, signal }) => api.messages(roomId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page: MessagePage) => (page.length < PAGE_SIZE ? undefined : (page[page.length - 1]?.id ?? undefined)),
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
  readonly status: "sending" | "uploading" | "failed";
  readonly error: string | null;
};

/**
 * Sends messages with their files. A send shows at once as pending; it leaves the pending list
 * when the message and every upload finished. Retrying reuses the client message id, so the server
 * returns the stored row instead of writing a second one.
 */
export function useSendQueue(roomId: string) {
  const client = useQueryClient();
  const [pending, setPending] = useState<readonly PendingSend[]>([]);
  const [uploadErrors, setUploadErrors] = useState<readonly string[]>([]);

  const patch = useCallback((clientMessageId: string, change: Partial<PendingSend>) => {
    setPending((current) => current.map((item) => (item.clientMessageId === clientMessageId ? { ...item, ...change } : item)));
  }, []);

  const run = useCallback(
    async (item: PendingSend) => {
      let message: Message;
      try {
        message = await api.postMessage(roomId, item.body, item.clientMessageId);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        patch(item.clientMessageId, { status: "failed", error: messageOf(error) });
        return;
      }
      upsertMessage(client, message);
      if (item.files.length > 0) patch(item.clientMessageId, { status: "uploading" });
      const failures: string[] = [];
      for (const file of item.files) {
        try {
          attachFile(client, roomId, message.id, await api.uploadFile(roomId, message.id, file));
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          failures.push(`${file.name} did not upload: ${messageOf(error)}`);
        }
      }
      setPending((current) => current.filter((entry) => entry.clientMessageId !== item.clientMessageId));
      if (failures.length > 0) setUploadErrors(failures);
    },
    [client, patch, roomId],
  );

  const send = useCallback(
    (body: string, files: readonly File[]) => {
      const item: PendingSend = { clientMessageId: crypto.randomUUID(), body, files, status: "sending", error: null };
      setPending((current) => [...current, item]);
      setUploadErrors([]);
      void run(item);
    },
    [run],
  );

  const retry = useCallback(
    (clientMessageId: string) => {
      const item = pending.find((entry) => entry.clientMessageId === clientMessageId);
      if (item === undefined) return;
      patch(clientMessageId, { status: "sending", error: null });
      void run(item);
    },
    [patch, pending, run],
  );

  const discard = useCallback((clientMessageId: string) => {
    setPending((current) => current.filter((entry) => entry.clientMessageId !== clientMessageId));
  }, []);

  return { pending, uploadErrors, send, retry, discard, clearUploadErrors: () => setUploadErrors([]) };
}

/** The body sent for a message that is only files: the file names. The log hides it under the files. */
export function attachmentCaption(names: readonly string[]): string {
  return names.join(", ");
}
