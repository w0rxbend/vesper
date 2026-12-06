import { deleteDB, openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Message, MessageFile } from "../api/schemas.ts";
import type { HistoryBlock } from "./historyBlocks.ts";

/*
  One IndexedDB database per signed-in account, named vesper-{accountId}. It is a cache of what
  the server already holds plus the outbox of unsent messages, and it is deleted on sign-out and
  on a 401. Bump DB_VERSION when a stored shape changes; the upgrade drops the derived stores and
  the app refills them from the server.

  idb (a 1 kB promise wrapper over IndexedDB) is used instead of Dexie: TanStack Query already
  gives the app reactivity and caching, so only typed transactions and index ranges are needed.
*/

export const DB_VERSION = 1;

/** A cached log message. `at` is the creation time used to order messages inside a room. */
export type CachedMessage = Message & { readonly at: number };

/** What the cache knows about one room's stored log. */
export type RoomMeta = {
  readonly roomId: string;
  /** Last time the room's log was opened; the least recently opened rooms are evicted first. */
  readonly lastAccess: number;
  /** Newest message id read over HTTP with no gap below it. Delta sync asks for messages after it. */
  readonly syncedThrough: string | null;
  /** When `syncedThrough` was last advanced; tombstones expire after 30 days, so an older sync starts over. */
  readonly syncedAt: number;
  /** The oldest message of the live tail is stored, so no older page of that tail exists. */
  readonly reachedStart: boolean;
  /**
   * Separate gap-free stretches. Absent means the stored rows are one block in index order.
   * Optional on purpose: RoomMeta is schemaless, so this needs no database version bump.
   */
  readonly blocks?: readonly HistoryBlock[];
};

export type OutboxState = "queued" | "sending" | "uploading" | "failed";

/**
 * A file the outbox will upload. The bytes stay in the upload manager (or are picked again after a
 * reload). Storing the File here would copy a multi-gigabyte blob into IndexedDB.
 * Part progress is not here: `uploaded` counts finished files, and the upload session counts parts.
 * Old rows stored a File; readers copy these fields and the next write drops the blob.
 */
export type OutboxAttachment = {
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
  readonly type: string;
};

/** A message written on this device and not yet confirmed by the server, with its files. */
export type OutboxEntry = {
  readonly clientMessageId: string;
  readonly roomId: string;
  readonly body: string;
  readonly files: readonly OutboxAttachment[];
  readonly createdAt: number;
  readonly state: OutboxState;
  /** How many whole files already finished, in order. */
  readonly uploaded: number;
  readonly error: string | null;
  readonly attempts: number;
};

export type KvRecord = { readonly value: unknown; readonly storedAt: number };

export interface VesperSchema extends DBSchema {
  kv: { key: string; value: KvRecord };
  messages: { key: string; value: CachedMessage; indexes: { byRoom: [string, number, string] } };
  rooms: { key: string; value: RoomMeta };
  outbox: { key: string; value: OutboxEntry };
}

export type VesperDb = IDBPDatabase<VesperSchema>;
export type { MessageFile };

export function accountDbName(accountId: string): string {
  return `vesper-${accountId}`;
}

/**
 * Opens (or creates) the account's database. The connection closes itself when another tab deletes
 * or upgrades the database, so a sign-out in one tab is never blocked by another.
 */
export async function openAccountDb(accountId: string, onClosed: () => void = () => {}): Promise<VesperDb> {
  const db = await openDB<VesperSchema>(accountDbName(accountId), DB_VERSION, {
    upgrade(database) {
      for (const name of database.objectStoreNames) database.deleteObjectStore(name);
      database.createObjectStore("kv");
      const messages = database.createObjectStore("messages", { keyPath: "id" });
      messages.createIndex("byRoom", ["roomId", "at", "id"]);
      database.createObjectStore("rooms", { keyPath: "roomId" });
      database.createObjectStore("outbox", { keyPath: "clientMessageId" });
    },
    blocking() {
      db.close();
      onClosed();
    },
    terminated: onClosed,
  });
  return db;
}

/**
 * Runs an IndexedDB operation, treating a connection closed underneath it as "nothing stored".
 * That happens when a sign-out in another tab deletes the database, or when a closed shell's
 * background work finishes late; the account's data is gone or owned by a newer connection then.
 */
export async function whenOpen<T>(fallback: T, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DOMException && (error.name === "InvalidStateError" || error.name === "AbortError")) return fallback;
    throw error;
  }
}

/** Deletes the account's database. Open connections in other tabs close themselves (see openAccountDb). */
export async function deleteAccountDb(accountId: string): Promise<void> {
  await deleteDB(accountDbName(accountId));
}

const ACCOUNT_DB_NAME = /^vesper-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Deletes every account database in this browser except `keepAccountId`'s. Only one account can be
 * signed in per browser (the session cookie is shared), so any other database is left over from an
 * earlier session, for example one that ended with a 401 while no shell was open.
 */
export async function deleteOtherAccountDbs(keepAccountId: string): Promise<void> {
  const keep = accountDbName(keepAccountId);
  const databases = await indexedDB.databases();
  const stale = databases.flatMap(({ name }) => (name !== undefined && name !== keep && ACCOUNT_DB_NAME.test(name) ? [name] : []));
  await Promise.all(stale.map((name) => deleteDB(name)));
}

/**
 * IndexedDB is missing in a few browser modes. The app then uses an in-memory implementation
 * (fake-indexeddb, loaded only in that case), so there is a single code path and the cache simply
 * lasts for the tab's lifetime.
 */
export async function ensureIndexedDb(): Promise<void> {
  if (await indexedDbWorks()) return;
  const memory = await import("fake-indexeddb");
  Object.assign(globalThis, { indexedDB: memory.indexedDB, IDBKeyRange: memory.IDBKeyRange });
}

const PROBE_NAME = "vesper-probe";

async function indexedDbWorks(): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  try {
    const probe = indexedDB.open(PROBE_NAME);
    return await new Promise<boolean>((resolve) => {
      probe.onsuccess = () => {
        probe.result.close();
        indexedDB.deleteDatabase(PROBE_NAME);
        resolve(true);
      };
      probe.onerror = () => resolve(false);
    });
  } catch (error) {
    if (error instanceof DOMException) return false;
    throw error;
  }
}
