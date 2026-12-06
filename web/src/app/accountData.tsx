import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { z } from "zod";
import { api, queryKeys } from "../lib/api/client.ts";
import {
  idbUploadStore,
  PART_ATTEMPTS,
  uploadClient,
  UploadManager,
  waitForPart,
} from "../lib/upload/uploadManager.ts";
import { ApiError } from "../lib/api/http.ts";
import type { Account, Message, MessageFile } from "../lib/api/schemas.ts";
import { DEFAULT_SETTINGS, versionedSettingsSchema, type VersionedSettings } from "../lib/settings/schema.ts";
import { settingsRemote } from "../lib/settings/settingsRemote.ts";
import { SettingsStore } from "../lib/settings/settingsStore.ts";
import { applyAccent } from "../lib/settings/accent.ts";
import { applyAppearance, forgetAppearance, rememberAppearance } from "../lib/settings/theme.ts";
import { deleteAccountDb, deleteOtherAccountDbs, ensureIndexedDb, openAccountDb, type VesperDb } from "../lib/store/db.ts";
import { ACCOUNT_KV_KEY, forgetLastAccount, rememberLastAccount } from "../lib/store/lastAccount.ts";
import { MessageCache } from "../lib/store/messageCache.ts";
import { hydrateQueries, persistQueries, QUERY_KEY_PREFIX } from "../lib/store/queryPersist.ts";
import { persistIfGranted } from "../lib/store/storage.ts";
import { idbOutboxStorage, Outbox } from "../lib/sync/outbox.ts";
import { browserChannel, browserLocks, type Channel, type LockRunner } from "../lib/sync/platform.ts";
import { AccountEvents } from "../lib/sync/accountEvents.ts";
import { RoomSync } from "../lib/sync/roomSync.ts";
import { attachInLog, putInLog, refreshLogFromCache } from "./roomLog.ts";

/**
 * Everything kept for the signed-in account in this browser: the IndexedDB cache, room sync, the
 * outbox, the settings, and the account's BroadcastChannel to its other tabs. One instance per
 * signed-in shell; it is closed when the shell unmounts and deleted on sign-out or a 401.
 */
export type AccountData = {
  readonly accountId: string;
  /** Identifies this tab on the account channel. */
  readonly tabId: string;
  readonly db: VesperDb;
  readonly cache: MessageCache;
  readonly sync: RoomSync;
  readonly outbox: Outbox;
  /** Chunked uploads. Lives here, not on the room screen, so changing rooms does not stop them. */
  readonly uploads: UploadManager;
  readonly settings: SettingsStore;
  readonly channel: Channel;
  readonly locks: LockRunner;
  readonly events: AccountEvents;
  /** Rooms whose log is open in this tab; budget eviction never drops them. */
  readonly openRooms: Set<string>;
  /** Rooms being read right now in this tab (newest message visible, tab visible). Live messages there do not count as unread. */
  readonly readingRooms: Set<string>;
  /** Delta-syncs a room, re-reads its loaded log, and tells the other tabs. */
  revalidateRoom(roomId: string): Promise<void>;
  /** Drops cached messages and lists (Settings, "clear local cache"). The outbox stays. */
  clearCache(): Promise<void>;
  close(): void;
};

/** Messages on the account channel other than the socket hub's. */
const channelMessageSchema = z.discriminatedUnion("topic", [
  z.object({ topic: z.literal("outbox") }),
  z.object({ topic: z.literal("settings"), value: versionedSettingsSchema }),
  z.object({ topic: z.literal("signed-out") }),
  z.object({ topic: z.literal("room-written"), roomId: z.guid() }),
]);

const registry = new WeakMap<QueryClient, AccountData>();
/** Account data still opening, so a wipe that starts meanwhile can close it before deleting. */
const opening = new WeakMap<QueryClient, Promise<AccountData>>();

/** The account data of the shell using `client`, for code outside React (frame handlers, the 401 hook). */
export function accountDataOf(client: QueryClient): AccountData | undefined {
  return registry.get(client);
}

const BUDGET_DELAY_MS = 5_000;

/** Reports a failure in background work that has no screen to show it on. */
export function reportBackground(error: unknown): void {
  // Expected failures (offline, a refused request) retry on the next focus, reconnect, or open.
  if (error instanceof ApiError) return;
  console.error("Vesper background task failed", error);
}

export function openAccountData(accountId: string, client: QueryClient): Promise<AccountData> {
  const pending = openAccountDataNow(accountId, client);
  opening.set(client, pending);
  const settle = () => {
    if (opening.get(client) === pending) opening.delete(client);
  };
  pending.then(settle, settle);
  return pending;
}

async function openAccountDataNow(accountId: string, client: QueryClient): Promise<AccountData> {
  await ensureIndexedDb();
  const db = await openAccountDb(accountId);
  const channel = browserChannel(`vesper-${accountId}`);
  const locks = browserLocks();
  const events = new AccountEvents();
  const cache = new MessageCache(db);
  const sync = new RoomSync(cache, api.messages);
  const openRooms = new Set<string>();

  let budgetTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleBudget = () => {
    budgetTimer ??= setTimeout(() => {
      budgetTimer = null;
      cache.enforceBudget(openRooms).catch(reportBackground);
    }, BUDGET_DELAY_MS);
  };

  const settings = new SettingsStore({
    remote: settingsRemote,
    cache: {
      read: async () => {
        const parsed = versionedSettingsSchema.safeParse((await db.get("kv", "settings"))?.value);
        return parsed.success ? parsed.data : null;
      },
      write: async (value: VersionedSettings) => {
        await db.put("kv", { value, storedAt: Date.now() }, "settings");
      },
    },
    onSaved: (value) => channel.post({ topic: "settings", value }),
    onError: reportBackground,
  });

  const uploads = new UploadManager({
    store: idbUploadStore(db),
    client: uploadClient,
    wait: waitForPart,
    random: Math.random,
    partAttempts: PART_ATTEMPTS,
  });
  const outbox = new Outbox({
    storage: idbOutboxStorage(db),
    locks,
    lockName: `vesper-outbox-${accountId}`,
    post: api.postMessage,
    holdFiles: (roomId, files) => {
      for (const file of files) uploads.hold(roomId, file);
    },
    upload: (roomId, messageId, attachment) => uploads.transfer(roomId, messageId, attachment),
    cancelUploads: async (roomId, files) => {
      for (const file of files) await uploads.cancel(roomId, file);
    },
    delivered: async (message: Message) => {
      await cache.write(message.roomId, { upserts: [message], authoritative: true });
      putInLog(client, message);
      channel.post({ topic: "room-written", roomId: message.roomId });
    },
    attached: async (roomId: string, messageId: string, file: MessageFile) => {
      await cache.attachFile(messageId, file);
      attachInLog(client, roomId, messageId, file);
    },
    uploadFailed: (roomId, problems) => events.uploadProblems(roomId, problems),
    changed: () => {
      events.outboxChanged();
      channel.post({ topic: "outbox" });
    },
    schedule: (callback, delay) => {
      const handle = setTimeout(callback, delay);
      return () => clearTimeout(handle);
    },
  });

  await hydrateQueries(client, db);
  const stopPersisting = persistQueries(client, db, reportBackground);

  const revalidateRoom = async (roomId: string) => {
    await sync.sync(roomId);
    await refreshLogFromCache(client, cache, roomId);
    channel.post({ topic: "room-written", roomId });
    scheduleBudget();
  };

  const stopListening = channel.listen((raw) => {
    const parsed = channelMessageSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    switch (message.topic) {
      case "outbox":
        events.outboxChanged();
        return;
      case "settings":
        settings.adopt(message.value);
        return;
      case "signed-out":
        client.setQueryData(queryKeys.account, null);
        return;
      case "room-written":
        refreshLogFromCache(client, cache, message.roomId).catch(reportBackground);
        return;
    }
  });

  const data: AccountData = {
    accountId,
    tabId: crypto.randomUUID(),
    db,
    cache,
    sync,
    outbox,
    uploads,
    settings,
    channel,
    locks,
    events,
    openRooms,
    readingRooms: new Set(),
    revalidateRoom,
    async clearCache() {
      // The cached account stays, so an offline start still works after clearing.
      const transaction = db.transaction(["messages", "rooms", "kv"], "readwrite");
      await Promise.all([
        transaction.objectStore("messages").clear(),
        transaction.objectStore("rooms").clear(),
        transaction.objectStore("kv").delete(IDBKeyRange.bound(QUERY_KEY_PREFIX, `${QUERY_KEY_PREFIX}\uffff`)),
        transaction.objectStore("kv").delete("settings"),
      ]);
      await transaction.done;
      await client.invalidateQueries();
    },
    close() {
      if (registry.get(client) === data) registry.delete(client);
      if (budgetTimer !== null) clearTimeout(budgetTimer);
      stopPersisting();
      stopListening();
      outbox.stop();
      uploads.stop();
      settings.stop();
      channel.close();
      db.close();
    },
  };
  registry.set(client, data);
  settings.init().catch(reportBackground);
  outbox.drain().catch(reportBackground);
  persistIfGranted().catch(reportBackground);
  deleteOtherAccountDbs(accountId).catch(reportBackground);
  return data;
}

/**
 * Deletes the account's local data: on sign-out and when any request answers 401. The other tabs
 * of the account hear "signed-out" and leave the signed-in shell too.
 */
export async function wipeAccountData(client: QueryClient, accountId: string | null): Promise<void> {
  // A warm start opens the shell before the session check answers, so the data may still be
  // opening; deleting first would let that open create the database again.
  // A failed open holds nothing to close.
  const data = registry.get(client) ?? (await opening.get(client)?.catch(() => undefined));
  const id = data?.accountId ?? accountId;
  forgetAppearance();
  applyAppearance(DEFAULT_SETTINGS.appearance);
  applyAccent(null, DEFAULT_SETTINGS.appearance.theme);
  forgetLastAccount();
  if (id === null) return;
  if (data !== undefined) {
    data.channel.post({ topic: "signed-out" });
    data.close();
  } else {
    const channel = browserChannel(`vesper-${id}`);
    channel.post({ topic: "signed-out" });
    channel.close();
  }
  await deleteAccountDb(id);
}

/** Exported for tests that render a screen with a partial AccountData; the app uses AccountDataProvider. */
export const AccountDataContext = createContext<AccountData | null>(null);

export function useAccountData(): AccountData {
  const data = use(AccountDataContext);
  if (data === null) throw new Error("useAccountData needs AccountDataProvider");
  return data;
}

/**
 * Opens the account's local data, paints cached lists into the query cache, applies the settings
 * theme, and keeps a copy of the account for an offline start.
 */
export function AccountDataProvider({ account, children }: { readonly account: Account; readonly children: ReactNode }) {
  const accountId = account.id;
  const client = useQueryClient();
  const [data, setData] = useState<AccountData | null>(null);
  const [failure, setFailure] = useState<unknown>(null);

  useEffect(() => {
    let alive = true;
    let opened: AccountData | null = null;
    openAccountData(accountId, client).then(
      (result) => {
        opened = result;
        if (alive) setData(result);
        else result.close();
      },
      (error: unknown) => {
        if (alive) setFailure(error);
      },
    );
    return () => {
      alive = false;
      opened?.close();
      setData(null);
    };
  }, [accountId, client]);

  useEffect(() => {
    // Wiped (sign-out or 401) before this effect ran: nothing may be stored for the account again.
    if (data === null || accountDataOf(client) !== data) return;
    rememberLastAccount(account.id);
    data.db.put("kv", { value: account, storedAt: Date.now() }, ACCOUNT_KV_KEY).catch(reportBackground);
  }, [account, data, client]);

  const accent = account.accent;
  useEffect(() => {
    if (data === null) return;
    const apply = () => {
      applyAppearance(data.settings.value.appearance);
      applyAccent(accent, data.settings.value.appearance.theme);
      rememberAppearance(data.settings.value.appearance);
    };
    apply();
    const flush = () => {
      if (document.visibilityState === "hidden") data.settings.flush().catch(reportBackground);
    };
    document.addEventListener("visibilitychange", flush);
    const unsubscribe = data.settings.subscribe(apply);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", flush);
    };
  }, [data, accent]);

  if (failure !== null) {
    return (
      <p role="alert" className="m-0 p-8 text-sm text-coral-soft">
        Vesper could not open its local storage in this browser. Reload the page to try again.
      </p>
    );
  }
  if (data === null) return null;
  return <AccountDataContext value={data}>{children}</AccountDataContext>;
}
