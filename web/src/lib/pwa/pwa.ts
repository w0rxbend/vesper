import { useSyncExternalStore } from "react";
import { registerSW } from "virtual:pwa-register";

/*
  The service worker (vite-plugin-pwa, Workbox) precaches the built app so it starts offline and
  falls back to index.html for navigations. It never caches /api, /ws, files, or avatars. A new
  build waits until the person accepts the update, so a call is never cut by a reload.
*/

export type PwaState = { readonly updateReady: boolean; readonly offlineReady: boolean };

let state: PwaState = { updateReady: false, offlineReady: false };
const listeners = new Set<() => void>();
let applyUpdate: ((reload?: boolean) => Promise<void>) | null = null;

function set(change: Partial<PwaState>): void {
  state = { ...state, ...change };
  for (const listener of listeners) listener();
}

/** Registers the service worker in production builds. Call once at startup. */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  applyUpdate = registerSW({
    onNeedRefresh: () => set({ updateReady: true }),
    onOfflineReady: () => set({ offlineReady: true }),
  });
}

export type PwaUpdate = PwaState & {
  /** Activates the waiting build and reloads the page. */
  update(): void;
  /** Hides the prompt until the next build is found. */
  dismiss(): void;
};

/** The update prompt state for a "new version available" notice. */
export function usePwaUpdate(): PwaUpdate {
  const current = useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
  );
  return {
    ...current,
    update: () => void applyUpdate?.(true),
    dismiss: () => set({ updateReady: false, offlineReady: false }),
  };
}
