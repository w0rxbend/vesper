export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_CAP_MS = 30_000;

/**
 * Delay before reconnect attempt number `attempt` (0 for the first retry).
 * Exponential growth capped at 30 s, with "equal jitter": half the window is fixed and half is random,
 * so a server restart does not get every tab back in the same millisecond, yet no retry fires instantly.
 */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const exponent = Math.min(Math.max(0, Math.floor(attempt)), 16);
  const window = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** exponent);
  const jitter = Math.min(Math.max(random(), 0), 1);
  return Math.round(window / 2 + (window / 2) * jitter);
}
