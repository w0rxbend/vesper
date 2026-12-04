import { lazy } from "react";

// LiveKit is about 170 kB gzip. Everything that imports it at runtime is reached only through the
// loaders below, so the signed-in shell renders without it and the chunk loads when a call needs it.

export const loadCallEngine = () => import("./callEngine.ts");
const loadPreJoin = () => import("./PreJoinDialog.tsx");
const loadMiniCallBar = () => import("./MiniCallBar.tsx");
const loadRoomCallArea = () => import("./RoomCallArea.tsx");
const loadCallAudio = () => import("./CallAudio.tsx");

export const LazyPreJoinDialog = lazy(() => loadPreJoin().then((module) => ({ default: module.PreJoinDialog })));
export const LazyMiniCallBar = lazy(() => loadMiniCallBar().then((module) => ({ default: module.MiniCallBar })));
export const LazyRoomCallArea = lazy(() => loadRoomCallArea().then((module) => ({ default: module.RoomCallArea })));
export const LazyCallAudio = lazy(() => loadCallAudio().then((module) => ({ default: module.CallAudio })));

const IDLE_FALLBACK_MS = 2_000;

/**
 * Fetches the call code once the browser is idle, so a later Join opens without a wait.
 * Returns the cancel function for an effect cleanup.
 */
export function prefetchCallCodeWhenIdle(): () => void {
  const prefetch = () => {
    void Promise.all([loadCallEngine(), loadPreJoin(), loadMiniCallBar(), loadRoomCallArea(), loadCallAudio()]).catch((error: unknown) => {
      // Offline or a deploy in progress: the real load retries when a call needs the code.
      if (!(error instanceof TypeError)) throw error;
    });
  };
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(prefetch);
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(prefetch, IDLE_FALLBACK_MS);
  return () => window.clearTimeout(handle);
}
