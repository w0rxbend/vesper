import { IconButton } from "../../ui/Button.tsx";
import { useCall } from "./CallProvider.tsx";

/** One-line call messages (ended elsewhere, a device refused) that stay until dismissed. */
export function CallNotice() {
  const { notice, dismissNotice } = useCall();
  return (
    <div aria-live="assertive" className="pointer-events-none fixed inset-x-3 top-3 z-50 flex justify-center">
      {notice === null ? null : (
        <div
          role="alert"
          className="pointer-events-auto flex max-w-lg animate-rise items-center gap-3 rounded-[18px] border border-line-strong bg-panel/95 py-2 ps-4 pe-2 text-sm text-fg shadow-[var(--shadow-dock)] backdrop-blur-xl"
        >
          <span className="min-w-0 flex-1">{notice}</span>
          <IconButton icon="close" label="Dismiss message" size="sm" onClick={dismissNotice} />
        </div>
      )}
    </div>
  );
}
