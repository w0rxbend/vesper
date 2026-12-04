import { useEffect, useId, useRef, type ReactNode } from "react";
import { IconButton } from "./Button.tsx";

type SheetProps = {
  readonly open: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
};

/** A modal panel sliding in from the inline end, used for the room log over a phone-sized call. */
export function Sheet({ open, title, onClose, children }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-0 ms-auto h-dvh max-h-dvh w-full max-w-md overflow-hidden border-0 border-s border-line bg-panel p-0 text-fg open:animate-slide-in"
    >
      {open ? (
        <div className="flex h-full flex-col">
          <header className="flex items-center gap-3 px-4 pt-[calc(14px+env(safe-area-inset-top))] pb-2">
            <h2 id={titleId} className="m-0 flex-1 text-[17px] font-semibold">
              {title}
            </h2>
            <IconButton icon="close" label={`Close ${title.toLowerCase()}`} size="sm" onClick={onClose} />
          </header>
          <div className="flex min-h-0 flex-1 flex-col pb-[env(safe-area-inset-bottom)]">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}
