import { gradientFor, initialsOf } from "../lib/format.ts";
import { cx } from "./cx.ts";

type AvatarProps = {
  readonly id: string;
  readonly name: string;
  readonly size?: number;
  /** Rooms use a rounded square; people use a circle. */
  readonly shape?: "circle" | "square";
  readonly className?: string;
  /** Presence dot colour, when known. */
  readonly presence?: "online" | "away";
};

export function Avatar({ id, name, size = 36, shape = "circle", className, presence }: AvatarProps) {
  const fontSize = Math.max(11, Math.round(size * 0.34));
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
      {presence === undefined ? null : (
        <span
          className={cx(
            "absolute -right-px -bottom-px size-2.5 rounded-full border-2 border-panel",
            presence === "online" ? "bg-mint" : "bg-[#4b5163]",
          )}
        />
      )}
    </span>
  );
}
