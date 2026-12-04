import type { ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon } from "./Icon.tsx";

/** An inline error or warning that screen readers announce when it appears. */
export function ErrorNote({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <p
      role="alert"
      className={cx(
        "m-0 flex items-start gap-2 rounded-control border border-coral/35 bg-coral/12 px-3 py-2.5 text-[13px] leading-snug text-coral-soft",
        className,
      )}
    >
      <Icon name="alert" size={16} className="mt-px shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Loading placeholder rows that keep layout steady while data arrives. */
export function SkeletonRows({ count = 3, label }: { readonly count?: number; readonly label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-3">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="h-14 animate-pulse rounded-control bg-wash motion-reduce:animate-none" />
      ))}
    </div>
  );
}

export function EmptyNote({ children }: { readonly children: ReactNode }) {
  return <p className="m-0 rounded-control border border-dashed border-line-strong px-4 py-5 text-sm leading-relaxed text-muted">{children}</p>;
}
