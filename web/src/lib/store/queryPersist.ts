import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { z } from "zod";
import {
  bookmarkListSchema,
  contactListSchema,
  contactRequestListSchema,
  inviteListSchema,
  roomListSchema,
  roomSchema,
} from "../api/schemas.ts";
import type { VesperDb } from "./db.ts";

/*
  Paint-from-cache for the small lists: successful answers of these queries are copied to
  IndexedDB, and the next start puts them back into the query cache with their stored time, so
  screens render at once and the queries refetch them as stale. Stored data is parsed again on the
  way back: a tab running a newer build may have written a different shape.
*/

const PERSISTED: Record<string, z.ZodType> = {
  rooms: roomListSchema,
  room: roomSchema,
  contacts: contactListSchema,
  "contact-requests": contactRequestListSchema,
  bookmarks: bookmarkListSchema,
  invites: inviteListSchema,
};

const WRITE_DELAY_MS = 300;
export const QUERY_KEY_PREFIX = "query:";

function schemaFor(queryKey: QueryKey): z.ZodType | undefined {
  const head = queryKey[0];
  return typeof head === "string" ? PERSISTED[head] : undefined;
}

/**
 * Fills the query cache from IndexedDB. Queries that already have data keep it. Hydrated queries
 * are marked invalid so their first observer refetches them even inside staleTime: every tab
 * writes the shared copy, and the last write may be an older answer than the server's.
 */
export async function hydrateQueries(client: QueryClient, db: VesperDb): Promise<void> {
  const transaction = db.transaction("kv");
  const range = IDBKeyRange.bound(QUERY_KEY_PREFIX, `${QUERY_KEY_PREFIX}\uffff`);
  const [keys, records] = await Promise.all([transaction.store.getAllKeys(range), transaction.store.getAll(range)]);
  keys.forEach((key, index) => {
    const record = records[index];
    if (record === undefined) return;
    const queryKey = JSON.parse(key.slice(QUERY_KEY_PREFIX.length)) as QueryKey;
    const parsed = schemaFor(queryKey)?.safeParse(record.value);
    if (parsed?.success !== true || client.getQueryData(queryKey) !== undefined) return;
    client.setQueryData(queryKey, parsed.data, { updatedAt: record.storedAt });
    void client.invalidateQueries({ queryKey, exact: true, refetchType: "none" });
  });
}

/** Copies successful answers of the persisted queries to IndexedDB, batched. Returns the stop function. */
export function persistQueries(client: QueryClient, db: VesperDb, onError: (error: unknown) => void): () => void {
  const dirty = new Map<string, { value: unknown; storedAt: number }>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    const batch = [...dirty];
    dirty.clear();
    try {
      const transaction = db.transaction("kv", "readwrite");
      for (const [key, record] of batch) void transaction.store.put(record, key);
      transaction.done.catch(onError);
    } catch (error) {
      // A sign-out in another tab closed the database; its content is being deleted anyway.
      if (!(error instanceof DOMException && error.name === "InvalidStateError")) onError(error);
    }
  };

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    const { queryKey, state } = event.query;
    if (schemaFor(queryKey) === undefined || state.data === undefined) return;
    dirty.set(`${QUERY_KEY_PREFIX}${JSON.stringify(queryKey)}`, { value: state.data, storedAt: state.dataUpdatedAt });
    timer ??= setTimeout(flush, WRITE_DELAY_MS);
  });

  return () => {
    unsubscribe();
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
}
