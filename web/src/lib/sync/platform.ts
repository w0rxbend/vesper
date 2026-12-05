/*
  The two browser primitives behind multi-tab coordination, behind small interfaces so the logic
  that uses them can be tested with in-memory fakes (see testing.ts).
*/

/**
 * Runs `hold` while holding the exclusive lock `name`, waiting until the lock is free. The lock is
 * released when `hold` settles, or by the browser when the tab closes.
 */
export type LockRunner = (name: string, hold: () => Promise<void>) => Promise<void>;

/** A same-origin message bus between tabs. A tab never receives its own messages. */
export type Channel = {
  post(message: unknown): void;
  listen(handler: (message: unknown) => void): () => void;
  close(): void;
};

/**
 * navigator.locks when present. Without it (very old browsers) every tab gets the lock at once,
 * which degrades to the round 1 behavior: one socket per tab.
 */
export function browserLocks(): LockRunner {
  if (typeof navigator !== "undefined" && "locks" in navigator && navigator.locks !== undefined) {
    const locks = navigator.locks;
    return (name, hold) => locks.request(name, hold);
  }
  return (_name, hold) => hold();
}

/** A BroadcastChannel, or a silent channel where BroadcastChannel is missing. */
export function browserChannel(name: string): Channel {
  if (typeof BroadcastChannel === "undefined") return silentChannel();
  const channel = new BroadcastChannel(name);
  const handlers = new Set<(message: unknown) => void>();
  let closed = false;
  channel.onmessage = (event: MessageEvent) => {
    for (const handler of handlers) handler(event.data);
  };
  return {
    // A closed channel drops late messages (a goodbye sent while the shell unmounts) instead of throwing.
    post: (message) => {
      if (!closed) channel.postMessage(message);
    },
    listen(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    close: () => {
      closed = true;
      handlers.clear();
      channel.close();
    },
  };
}

function silentChannel(): Channel {
  return { post: () => {}, listen: () => () => {}, close: () => {} };
}
