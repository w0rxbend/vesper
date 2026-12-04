import { useEffect, useState } from "react";
import { formatDuration } from "../../lib/format.ts";

/** Seconds since this tab connected, ticking once a second. */
export function useCallClock(connectedAt: number | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (connectedAt === null) return;
    const handle = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(handle);
  }, [connectedAt]);
  return connectedAt === null ? null : formatDuration((now - connectedAt) / 1_000);
}
