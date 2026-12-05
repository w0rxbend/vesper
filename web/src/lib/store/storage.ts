/*
  Storage durability and usage. Browsers may evict IndexedDB under pressure unless the origin's
  storage is persisted. Chromium grants persistence silently to engaged sites, while Firefox asks
  the person, so the app requests it on start only when the permission is already granted and
  leaves the explicit request to a button (Settings, "Privacy & data").
*/

export type StorageUsage = { readonly usage: number; readonly quota: number; readonly persisted: boolean };

/** Persists storage on start when that needs no prompt. */
export async function persistIfGranted(): Promise<void> {
  if (navigator.storage?.persist === undefined || navigator.permissions === undefined) return;
  if (await navigator.storage.persisted()) return;
  try {
    const status = await navigator.permissions.query({ name: "persistent-storage" });
    if (status.state === "granted") await navigator.storage.persist();
  } catch (error) {
    // Browsers that do not know the "persistent-storage" permission name reject the query.
    if (!(error instanceof TypeError)) throw error;
  }
}

/** Asks for persistent storage. Call from a button: Firefox shows a prompt. */
export async function requestPersistentStorage(): Promise<boolean> {
  if (navigator.storage?.persist === undefined) return false;
  return navigator.storage.persist();
}

export async function storageUsage(): Promise<StorageUsage | null> {
  if (navigator.storage?.estimate === undefined) return null;
  const [estimate, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted()]);
  return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0, persisted };
}
