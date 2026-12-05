import { useState } from "react";
import type { Presence } from "../lib/api/schemas.ts";
import { gradientFor, initialsOf } from "../lib/format.ts";
import { cx } from "./cx.ts";

type AvatarProps = {
  readonly id: string;
  readonly name: string;
  readonly size?: number;
  /** Rooms use a rounded square; people use a circle. */
  readonly shape?: "circle" | "square";
  readonly className?: string;
  /** The uploaded picture (/api/avatars/...); the initials show while it loads or when it fails. */
  readonly src?: string | null;
  /** Shows a presence dot when known. */
  readonly presence?: Presence | null;
};

export const PRESENCE_LABEL: Record<Presence, string> = {
  online: "Online",
  idle: "Idle",
  dnd: "Do not disturb",
  offline: "Offline",
};

/**
 * A person or room picture: the uploaded image when there is one, otherwise initials on a stable
 * gradient. Decorative for screen readers; the name and presence are always written next to it
 * or in the surrounding label.
 */
export function Avatar({ id, name, size = 36, shape = "circle", className, src = null, presence = null }: AvatarProps) {
  const fontSize = Math.max(11, Math.round(size * 0.34));
  const [failed, setFailed] = useState<string | null>(null);
  const showImage = src !== null && failed !== src;
  return (
    <span
      aria-hidden="true"
      className={cx(
        "relative grid shrink-0 place-items-center font-semibold text-white select-none",
        shape === "circle" ? "rounded-full" : "rounded-control font-display",
        className,
      )}
      style={{ width: size, height: size, fontSize, background: gradientFor(id) }}
    >
      <span className="drop-shadow-[0_1px_1px_rgb(0_0_0/0.35)]">{initialsOf(name)}</span>
      {showImage ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(src)}
          className={cx("absolute inset-0 size-full object-cover", shape === "circle" ? "rounded-full" : "rounded-control")}
        />
      ) : null}
      {presence === null ? null : <PresenceDot presence={presence} size={size} />}
    </span>
  );
}

/**
 * The dot differs in shape as well as color, so presence never depends on color alone: online is
 * solid, idle is a crescent, do-not-disturb has a bar, offline is a hollow ring.
 */
export function PresenceDot({ presence, size }: { readonly presence: Presence; readonly size: number }) {
  const dot = Math.max(10, Math.round(size * 0.3));
  return (
    <span
      className="absolute -right-0.5 -bottom-0.5 grid place-items-center rounded-full border-2 border-panel bg-panel"
      style={{ width: dot, height: dot }}
    >
      <svg viewBox="0 0 10 10" className="size-full" focusable="false">
        {presence === "online" ? <circle cx="5" cy="5" r="5" className="fill-mint" /> : null}
        {presence === "idle" ? <path d="M5 0a5 5 0 1 0 5 5 3.6 3.6 0 0 1-5-5z" className="fill-amber" /> : null}
        {presence === "dnd" ? (
          <>
            <circle cx="5" cy="5" r="5" className="fill-coral" />
            <rect x="2.2" y="4" width="5.6" height="2" rx="1" className="fill-panel" />
          </>
        ) : null}
        {presence === "offline" ? <circle cx="5" cy="5" r="3.6" strokeWidth="2.4" className="fill-none stroke-faint" /> : null}
      </svg>
    </span>
  );
}
