import { useEffect, useRef, useState } from "react";
import { dismissToast, TOAST_MS, useToasts, type Toast } from "../app/toasts.ts";
import { Button, IconButton } from "./Button.tsx";

/** The toast stack: bottom end on desktop, above the tab bar on phones. Announced politely. */
export function Toasts() {
  const toasts = useToasts();
  return (
    <section
      aria-label="Notifications"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-40 flex flex-col items-center gap-2 md:inset-x-auto md:right-6 md:bottom-6 md:items-end"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} />
      ))}
    </section>
  );
}

function ToastCard({ toast }: { readonly toast: Toast }) {
  const [paused, setPaused] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismissToast(toast.id), TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [paused, toast.id]);
  return (
    <div
      ref={ref}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!ref.current?.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
      className="pointer-events-auto flex w-full max-w-sm animate-rise items-start gap-3 rounded-card border border-line-strong bg-dock p-3.5 ps-4 text-fg shadow-[var(--shadow-dock)] backdrop-blur-xl"
    >
      <div className="min-w-0 flex-1">
        <p className="m-0 text-sm font-semibold">{toast.title}</p>
        {toast.body === undefined ? null : <p className="mt-0.5 mb-0 text-[13px] text-fg-soft">{toast.body}</p>}
        {toast.action === undefined ? null : (
          <Button
            size="sm"
            tone="primary"
            className="mt-2.5"
            onClick={() => {
              dismissToast(toast.id);
              toast.action?.run();
            }}
          >
            {toast.action.label}
          </Button>
        )}
      </div>
      <IconButton icon="close" size="sm" label="Dismiss" onClick={() => dismissToast(toast.id)} className="border-0 bg-transparent" />
    </div>
  );
}
