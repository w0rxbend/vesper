import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { Icon, type IconName } from "./Icon.tsx";

export type ButtonTone = "primary" | "pearl" | "ghost" | "danger" | "quiet" | "mint";
export type ButtonSize = "sm" | "md" | "lg";

const TONES: Record<ButtonTone, string> = {
  primary: "bg-accent-strong text-on-accent hover:brightness-110 shadow-[var(--shadow-accent)]",
  pearl: "bg-pearl text-on-pearl hover:brightness-105",
  ghost: "bg-wash-strong text-fg hover:bg-wash-hover border border-line",
  danger: "bg-coral text-on-coral hover:brightness-110",
  mint: "bg-mint text-on-mint hover:bg-mint-soft",
  quiet: "bg-transparent text-fg-soft hover:bg-wash-strong hover:text-fg",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-9 px-3 text-[13px] rounded-chip gap-1.5",
  md: "h-11 px-4 text-sm rounded-control gap-2",
  lg: "h-12 px-5 text-[15px] rounded-control gap-2",
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly tone?: ButtonTone;
  readonly size?: ButtonSize;
  readonly icon?: IconName;
  readonly busy?: boolean;
  readonly children: ReactNode;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { tone = "ghost", size = "md", icon, busy = false, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
      className={cx(
        "inline-flex shrink-0 cursor-pointer items-center justify-center font-semibold whitespace-nowrap transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-55",
        TONES[tone],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {busy ? <Spinner /> : icon !== undefined ? <Icon name={icon} size={size === "sm" ? 16 : 18} /> : null}
      {children}
    </button>
  );
});

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly icon: IconName;
  /** Accessible name; icon-only buttons always need one. */
  readonly label: string;
  readonly size?: "sm" | "md";
  readonly struck?: boolean;
  /** Fills the icon, for an "on" state such as a starred favorite. */
  readonly filled?: boolean;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, size = "md", struck = false, filled = false, className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        "grid shrink-0 cursor-pointer place-items-center border border-line bg-wash text-fg-soft transition-colors duration-150 hover:bg-wash-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "size-9 rounded-chip" : "size-11 rounded-control",
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={size === "sm" ? 17 : 20} struck={struck} filled={filled} />
    </button>
  );
});

export function Spinner({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none",
        className,
      )}
    />
  );
}
