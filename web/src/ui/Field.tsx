import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cx } from "./cx.ts";

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  readonly label: string;
  readonly hint?: ReactNode;
  readonly error?: string | null;
};

/** A labelled text input with hint and error text tied to it through aria-describedby. */
export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, hint, error, className, id, ...rest },
  ref,
) {
  const generated = useId();
  const inputId = id ?? generated;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const describedBy = cx(hint !== undefined && hintId, error !== null && error !== undefined && errorId);
  const invalid = error !== null && error !== undefined;
  return (
    <div className={cx("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={inputId} className="text-[13px] font-medium text-fg-soft">
        {label}
      </label>
      <input
        ref={ref}
        id={inputId}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy.length > 0 ? describedBy : undefined}
        className={cx(
          "h-12 w-full min-w-0 rounded-control border bg-wash px-3.5 text-[15px] text-fg outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-faint focus:border-accent focus:shadow-[0_0_0_4px_rgb(124_92_255/0.25)]",
          invalid ? "border-coral" : "border-line-strong",
        )}
        {...rest}
      />
      {hint === undefined ? null : (
        <p id={hintId} className="m-0 text-xs text-muted">
          {hint}
        </p>
      )}
      {invalid ? (
        <p id={errorId} className="m-0 text-xs font-medium text-coral-soft">
          {error}
        </p>
      ) : null}
    </div>
  );
});
