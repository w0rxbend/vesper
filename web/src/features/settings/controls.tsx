import { useId, type ReactNode } from "react";
import { useSettingsStatus } from "../../app/settings.ts";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";

/** One settings section: a heading, a short explanation, and its rows. */
export function SettingsSection({ title, description, children }: { readonly title: string; readonly description?: string; readonly children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4 rounded-card border border-line bg-wash p-panel">
      <div>
        <h2 id={id} className="m-0 text-lg font-semibold">
          {title}
        </h2>
        {description === undefined ? null : <p className="mt-1 mb-0 text-sm leading-relaxed text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

type SwitchProps = {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
};

/** An on/off setting: a button with role="switch", labelled and described by the text beside it. */
export function SwitchRow({ label, description, checked, onChange, disabled = false }: SwitchProps) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <div id={labelId} className="text-sm font-medium text-fg">
          {label}
        </div>
        {description === undefined ? null : (
          <p id={descriptionId} className="mt-0.5 mb-0 text-[13px] leading-snug text-muted">
            {description}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative mt-0.5 h-7 w-12 shrink-0 cursor-pointer rounded-full border transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50",
          checked ? "border-accent-strong bg-accent-strong" : "border-field-border bg-wash-strong",
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            "absolute top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-full shadow-sm transition-[left] duration-150",
            checked ? "left-[calc(100%-1.4rem)] bg-on-accent text-accent-strong" : "left-1 bg-muted text-panel",
          )}
        >
          {checked ? <Icon name="check" size={12} /> : null}
        </span>
      </button>
    </div>
  );
}

export type Choice<T extends string> = { readonly value: T; readonly label: string; readonly description?: string };

type ChoiceGroupProps<T extends string> = {
  readonly legend: string;
  readonly description?: string;
  readonly value: T;
  readonly choices: readonly Choice<T>[];
  readonly onChange: (value: T) => void;
  /** Draws a picture above each choice's label (theme previews). */
  readonly preview?: (value: T) => ReactNode;
  readonly columns?: 2 | 3 | 4;
};

/**
 * One of several values, as native radio buttons styled as cards. The browser gives the radio
 * group its keyboard behavior: Tab enters the group, the arrow keys move and select.
 */
export function ChoiceGroup<T extends string>({ legend, description, value, choices, onChange, preview, columns = 3 }: ChoiceGroupProps<T>) {
  const name = useId();
  const descriptionId = useId();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0" aria-describedby={description === undefined ? undefined : descriptionId}>
      <legend className="mb-0 p-0 text-sm font-medium text-fg">{legend}</legend>
      {description === undefined ? null : (
        <p id={descriptionId} className="m-0 text-[13px] leading-snug text-muted">
          {description}
        </p>
      )}
      <div
        className={cx(
          "grid gap-2.5",
          columns === 2 && "grid-cols-1 sm:grid-cols-2",
          columns === 3 && "grid-cols-1 sm:grid-cols-3",
          columns === 4 && "grid-cols-2 sm:grid-cols-4",
        )}
      >
        {choices.map((choice) => {
          const selected = choice.value === value;
          return (
            <label
              key={choice.value}
              className={cx(
                "relative flex cursor-pointer flex-col gap-2 rounded-control border p-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-soft",
                selected ? "border-accent bg-accent/14" : "border-line-strong bg-wash hover:bg-wash-strong",
              )}
            >
              <input type="radio" name={name} value={choice.value} checked={selected} onChange={() => onChange(choice.value)} className="sr-only" />
              {preview === undefined ? null : preview(choice.value)}
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={cx("grid size-4 shrink-0 place-items-center rounded-full border-2", selected ? "border-accent-soft" : "border-faint")}
                >
                  {selected ? <span className="size-2 rounded-full bg-accent-soft" /> : null}
                </span>
                <span className="text-sm font-semibold text-fg">{choice.label}</span>
              </span>
              {choice.description === undefined ? null : <span className="text-xs leading-snug text-muted">{choice.description}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

const STATUS_TEXT = {
  idle: null,
  pending: "Saving…",
  saving: "Saving…",
  saved: "All changes saved",
  offline: "Offline. Your changes are kept and saved when the connection returns.",
  failed: "The server refused a change. The saved settings were restored.",
  device: "Saved in this browser. This server does not store settings yet.",
} as const;

/** Where the settings stand on the server, announced politely as it changes. */
export function SaveIndicator() {
  const status = useSettingsStatus();
  const text = STATUS_TEXT[status];
  return (
    <p role="status" className={cx("m-0 flex min-h-5 items-center gap-1.5 text-xs", status === "failed" ? "text-coral-soft" : status === "offline" ? "text-amber-soft" : "text-muted")}>
      {status === "saved" || status === "device" ? <Icon name="check" size={14} className="text-mint-soft" /> : null}
      {status === "pending" || status === "saving" ? <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-accent-soft motion-reduce:animate-none" /> : null}
      {text}
    </p>
  );
}
