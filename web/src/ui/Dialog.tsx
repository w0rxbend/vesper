import { useEffect, useId, useRef, type ReactNode } from "react";
import { cx } from "./cx.ts";
import { IconButton } from "./Button.tsx";

type DialogProps = {
  readonly open: boolean;
  readonly title: string;
  readonly description?: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly className?: string;
  /** Escape and the close button are refused while an action runs. */
  readonly locked?: boolean;
};

/**
 * A modal built on <dialog> with showModal(): the browser traps focus, makes the page inert,
 * and returns focus to the opener on close.
 */
export function Dialog({ open, title, description, onClose, children, className, locked = false }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description === undefined ? undefined : descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onClose();
      }}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog element itself.
        if (event.target === event.currentTarget && !locked) onClose();
      }}
      className={cx(
        "m-auto w-[min(100%-2rem,30rem)] max-h-[min(100dvh-2rem,48rem)] overflow-visible rounded-[24px] border border-line-strong bg-panel/95 p-0 text-fg shadow-[var(--shadow-shell)] backdrop-blur-xl open:animate-rise",
        className,
      )}
    >
      {open ? (
        <div className="flex max-h-[min(100dvh-2rem,48rem)] flex-col gap-5 overflow-y-auto p-6 scroll-quiet">
          <header className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="m-0 text-xl font-semibold">
                {title}
              </h2>
              {description === undefined ? null : (
                <p id={descriptionId} className="mt-1.5 mb-0 text-sm leading-relaxed text-muted">
                  {description}
                </p>
              )}
            </div>
            <IconButton icon="close" label="Close" size="sm" onClick={onClose} disabled={locked} />
          </header>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}
