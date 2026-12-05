import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocalData } from "../../app/device.ts";
import { useSettings, useUpdateSettings } from "../../app/settings.ts";
import { formatBytes } from "../../lib/format.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { SettingsSection, SwitchRow } from "./controls.tsx";

const usageKey = ["storage-usage"] as const;

/** Who sees your status, and what Vesper keeps in this browser. */
export function PrivacySection() {
  const privacy = useSettings().privacy;
  const update = useUpdateSettings();
  const local = useLocalData();
  const usage = useQuery({ queryKey: usageKey, queryFn: local.usage, staleTime: 0 });
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [persistAnswer, setPersistAnswer] = useState<boolean | null>(null);

  const clear = async () => {
    setClearing(true);
    setFailure(null);
    try {
      await local.clearCache();
      setCleared(true);
      setConfirming(false);
      await usage.refetch();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setFailure(`The cache could not be cleared. ${error.message}`);
    } finally {
      setClearing(false);
    }
  };

  const persist = async () => {
    setPersistAnswer(await local.persist());
    await usage.refetch();
  };

  const data = usage.data;
  return (
    <div className="flex flex-col gap-5">
      <SettingsSection title="Status">
        <SwitchRow
          label="Show my status"
          description="When off, you appear offline to everyone, and your status text is hidden."
          checked={privacy.showStatus}
          onChange={(showStatus) => update({ privacy: { showStatus } })}
        />
      </SettingsSection>
      <SettingsSection
        title="Data on this device"
        description="Vesper keeps your rooms, recent messages, and unsent messages in this browser so it opens fast and works offline. Signing out deletes it."
      >
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted">Used</dt>
          <dd className="m-0 font-medium">
            {usage.isPending ? "Measuring…" : data === null || data === undefined ? "This browser does not report it." : `${formatBytes(data.usage)} of ${formatBytes(data.quota)} available`}
          </dd>
          <dt className="text-muted">Kept under storage pressure</dt>
          <dd className="m-0 font-medium">{data == null ? "Unknown" : data.persisted ? "Yes" : "No, the browser may clear it when space runs low"}</dd>
        </dl>
        {data != null && data.quota > 0 ? (
          <div
            role="meter"
            aria-label="Storage used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round((data.usage / data.quota) * 100)}
            className="h-2 overflow-hidden rounded-full bg-wash-strong"
          >
            <span className="block h-full rounded-full bg-accent-strong" style={{ width: `${Math.max(1, Math.min(100, (data.usage / data.quota) * 100))}%` }} />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-3">
          {data != null && !data.persisted ? (
            <Button size="sm" tone="ghost" onClick={() => void persist()}>
              Keep data on this device
            </Button>
          ) : null}
          <Button size="sm" tone="danger" icon="trash" onClick={() => setConfirming(true)}>
            Clear local cache
          </Button>
        </div>
        {persistAnswer === false ? (
          <p role="status" className="m-0 text-xs text-muted">
            The browser declined. It decides this from how often you use the site; Vesper keeps working either way.
          </p>
        ) : null}
        {cleared ? (
          <p role="status" className="m-0 text-xs text-mint-soft">
            Cleared. Rooms and messages load again from the server.
          </p>
        ) : null}
      </SettingsSection>
      <Dialog
        open={confirming}
        title="Clear the local cache?"
        description="Cached rooms and messages are deleted from this browser and load again from the server. Messages you have not sent yet stay."
        onClose={() => setConfirming(false)}
        locked={clearing}
      >
        {failure === null ? null : <ErrorNote>{failure}</ErrorNote>}
        <div className="flex justify-end gap-3">
          <Button tone="quiet" onClick={() => setConfirming(false)} disabled={clearing}>
            Keep it
          </Button>
          <Button tone="danger" busy={clearing} onClick={() => void clear()}>
            Clear cache
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
