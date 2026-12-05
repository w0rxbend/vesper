import { useCallback, useState } from "react";
import { notificationPermission, requestNotificationPermission, type Permission } from "../lib/notify/notify.ts";
import { requestPersistentStorage, storageUsage, type StorageUsage } from "../lib/store/storage.ts";
import { useAccountData } from "./accountData.tsx";

export { usePwaUpdate, type PwaUpdate } from "../lib/pwa/pwa.ts";

/** Notification permission and a request function. Call `request` only from a click handler. */
export function useNotificationPermission(): { readonly permission: Permission; readonly request: () => Promise<Permission> } {
  const [permission, setPermission] = useState<Permission>(notificationPermission);
  const request = useCallback(async () => {
    const answer = await requestNotificationPermission();
    setPermission(answer);
    return answer;
  }, []);
  return { permission, request };
}

export type LocalData = {
  /** Bytes used and available for this origin, and whether storage is persisted; null when the browser cannot tell. */
  readonly usage: () => Promise<StorageUsage | null>;
  /** Asks the browser to keep the data under storage pressure. Call from a button (Firefox prompts). */
  readonly persist: () => Promise<boolean>;
  /** Deletes cached messages and lists for this account; unsent messages stay. Screens refetch. */
  readonly clearCache: () => Promise<void>;
};

/** For Settings, "Privacy & data". */
export function useLocalData(): LocalData {
  const data = useAccountData();
  return { usage: storageUsage, persist: requestPersistentStorage, clearCache: () => data.clearCache() };
}
