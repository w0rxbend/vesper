import { useSyncExternalStore } from "react";

/** A short notice in the corner: a live invite, a new version. Never for errors that need a decision. */
export type Toast = {
  readonly id: string;
  readonly title: string;
  readonly body?: string;
  readonly action?: { readonly label: string; readonly run: () => void };
};

/** Long enough to read and reach the action with the keyboard; hovering or focusing pauses it. */
export const TOAST_MS = 9_000;
const MAX_TOASTS = 3;

let toasts: readonly Toast[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Shows a toast; a toast with the same id replaces the older one. */
export function showToast(toast: Toast): void {
  toasts = [...toasts.filter((item) => item.id !== toast.id), toast].slice(-MAX_TOASTS);
  emit();
}

export function dismissToast(id: string): void {
  const next = toasts.filter((item) => item.id !== id);
  if (next.length === toasts.length) return;
  toasts = next;
  emit();
}

export function useToasts(): readonly Toast[] {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => toasts,
  );
}
