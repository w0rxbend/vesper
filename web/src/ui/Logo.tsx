import { cx } from "./cx.ts";

export function Logo({ size = 40, className }: { readonly size?: number; readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx("grid shrink-0 place-items-center font-display font-bold text-[#0b0a12]", className)}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.32),
        fontSize: Math.round(size * 0.43),
        background: "conic-gradient(from 200deg,#7c5cff,#ff5a7a,#ffb04a,#7c5cff)",
      }}
    >
      V
    </span>
  );
}
