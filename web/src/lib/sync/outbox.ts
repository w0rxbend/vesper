import { ApiError, isTransient, isUnauthenticated, messageOf } from "../api/http.ts";
import type { Message, MessageFile } from "../api/schemas.ts";
import { reconnectDelay } from "../socket/backoff.ts";
import { whenOpen, type OutboxEntry, type VesperDb } from "../store/db.ts";
import type { LockRunner } from "./platform.ts";

export type OutboxStorage = {
  all(): Promise<OutboxEntry[]>;
  get(clientMessageId: string): Promise<OutboxEntry | undefined>;
  put(entry: OutboxEntry): Promise<void>;
  delete(clientMessageId: string): Promise<void>;
};

/** The outbox store. Reads on a closed connection see an empty outbox (see whenOpen); writes still throw, so a new message is never dropped silently. */
export function idbOutboxStorage(db: VesperDb): OutboxStorage {
  return {
    all: () => whenOpen([], () => db.getAll("outbox")),
    get: (clientMessageId) => whenOpen(undefined, () => db.get("outbox", clientMessageId)),
    put: async (entry) => {
      await db.put("outbox", entry);
    },
    delete: (clientMessageId) => db.delete("outbox", clientMessageId),
  };
}

export type OutboxDeps = {
  readonly storage: OutboxStorage;
  readonly locks: LockRunner;
  /** One drain at a time per account across tabs, so no file uploads twice. */
  readonly lockName: string;
  readonly post: (roomId: string, body: string, clientMessageId: string) => Promise<Message>;
  readonly upload: (roomId: string, messageId: string, file: File) => Promise<MessageFile>;
  /** Stores and shows the confirmed message. Runs before the entry leaves the outbox, so the log never flickers. */
  readonly delivered: (message: Message) => Promise<void>;
  readonly attached: (roomId: string, messageId: string, file: MessageFile) => Promise<void>;
  /** Files the server refused for good; the message itself was sent. */
  readonly uploadFailed: (roomId: string, problems: readonly string[]) => void;
  /** The outbox content changed; views re-read it (in this tab and, through the app, in others). */
  readonly changed: () => void;
  readonly now?: () => number;
  readonly newId?: () => string;
  /** Schedules the next drain after a transient failure; returns a cancel function. */
  readonly schedule?: (callback: () => void, delay: number) => () => void;
};

export const WAITING_MESSAGE = "Waiting for the connection to send.";

type Outcome = "done" | "wait";

/**
 * Messages written on this device until the server confirms them. An entry is stored before the
 * first attempt, so it survives a reload or a closed tab, and every attempt reuses its
 * clientMessageId, which the server treats as an idempotency key: a retry after a lost answer
 * returns the stored message instead of writing a second one.
 *
 * Network failures and 5xx answers keep the entry queued and retry with backoff (and at once on
 * `drain()`, which the app calls when the browser comes online or the socket reconnects). Other
 * refusals mark it failed with the server's reason until the person retries or discards it.
 */
export class Outbox {
  private readonly deps: OutboxDeps;
  private readonly now: () => number;
  private readonly newId: () => string;
  private draining: Promise<void> | null = null;
  private again = false;
  private cancelRetry: (() => void) | null = null;
  private stopped = false;

  constructor(deps: OutboxDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? (() => crypto.randomUUID());
  }

  /** Stores a new message and starts sending it. Returns its clientMessageId. */
  async add(roomId: string, body: string, files: readonly File[]): Promise<string> {
    const entry: OutboxEntry = {
      clientMessageId: this.newId(),
      roomId,
      body,
      files: [...files],
      createdAt: this.now(),
      state: "queued",
      uploaded: 0,
      error: null,
      attempts: 0,
    };
    await this.deps.storage.put(entry);
    this.deps.changed();
    void this.drain();
    return entry.clientMessageId;
  }

  /** Entries oldest first, optionally for one room. */
  async list(roomId?: string): Promise<OutboxEntry[]> {
    const entries = await this.deps.storage.all();
    return entries.filter((entry) => roomId === undefined || entry.roomId === roomId).sort((a, b) => a.createdAt - b.createdAt);
  }

  async retry(clientMessageId: string): Promise<void> {
    const entry = await this.deps.storage.get(clientMessageId);
    if (entry === undefined) return;
    await this.deps.storage.put({ ...entry, state: "queued", error: null });
    this.deps.changed();
    void this.drain();
  }

  async discard(clientMessageId: string): Promise<void> {
    await this.deps.storage.delete(clientMessageId);
    this.deps.changed();
  }

  /**
   * Sends every queued entry in order. Calls during a drain make it run once more at the end,
   * unless it stopped on a transient failure: then the scheduled retry (or the next online or
   * reconnect event) runs it.
   */
  drain(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.draining !== null) {
      this.again = true;
      return this.draining;
    }
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.draining = this.deps
      .locks(this.deps.lockName, async () => {
        let outcome: Outcome;
        do {
          this.again = false;
          outcome = await this.drainOnce();
        } while (this.again && outcome === "done");
      })
      .finally(() => {
        this.draining = null;
      });
    return this.draining;
  }

  /** Stops scheduling drains; a drain in progress finishes its current entry. */
  stop(): void {
    this.stopped = true;
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private async drainOnce(): Promise<Outcome> {
    for (const entry of await this.list()) {
      if (this.stopped) return "done";
      if (entry.state === "failed") continue;
      if ((await this.deliver(entry)) === "wait") {
        this.scheduleRetry(entry.attempts);
        return "wait";
      }
    }
    return "done";
  }

  private async deliver(queued: OutboxEntry): Promise<Outcome> {
    const entry = await this.deps.storage.get(queued.clientMessageId);
    // Discarded or marked failed while waiting for the lock.
    if (entry === undefined || entry.state === "failed") return "done";
    await this.save({ ...entry, state: "sending" });
    let message: Message;
    try {
      message = await this.deps.post(entry.roomId, entry.body, entry.clientMessageId);
    } catch (error) {
      return this.failed(entry, error);
    }
    await this.deps.delivered(message);
    return this.uploadFiles(entry, message);
  }

  /**
   * Uploads the files still missing, in order. The confirmed message lists files already attached,
   * so an upload that finished just before a reload is not sent again.
   */
  private async uploadFiles(entry: OutboxEntry, message: Message): Promise<Outcome> {
    const start = Math.max(entry.uploaded, message.files.length);
    if (start < entry.files.length) await this.save({ ...entry, state: "uploading", uploaded: start });
    const problems: string[] = [];
    for (let index = start; index < entry.files.length; index += 1) {
      const file = entry.files[index];
      if (file === undefined) continue;
      try {
        await this.deps.attached(entry.roomId, message.id, await this.deps.upload(entry.roomId, message.id, file));
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (isTransient(error) || isUnauthenticated(error)) {
          await this.save({ ...entry, state: "queued", uploaded: index, attempts: entry.attempts + 1, error: WAITING_MESSAGE });
          // The retry resumes after the refused files, so they are reported now or never.
          if (problems.length > 0) this.deps.uploadFailed(entry.roomId, problems);
          return "wait";
        }
        problems.push(`${file.name} did not upload: ${messageOf(error)}`);
      }
      await this.deps.storage.put({ ...entry, state: "uploading", uploaded: index + 1 });
    }
    await this.deps.storage.delete(entry.clientMessageId);
    this.deps.changed();
    if (problems.length > 0) this.deps.uploadFailed(entry.roomId, problems);
    return "done";
  }

  private async failed(entry: OutboxEntry, error: unknown): Promise<Outcome> {
    if (!(error instanceof ApiError)) throw error;
    if (isTransient(error) || isUnauthenticated(error)) {
      await this.save({ ...entry, state: "queued", attempts: entry.attempts + 1, error: WAITING_MESSAGE });
      return "wait";
    }
    await this.save({ ...entry, state: "failed", error: messageOf(error) });
    return "done";
  }

  private async save(entry: OutboxEntry): Promise<void> {
    await this.deps.storage.put(entry);
    this.deps.changed();
  }

  private scheduleRetry(attempts: number): void {
    const schedule = this.deps.schedule;
    if (schedule === undefined) return;
    this.cancelRetry?.();
    this.cancelRetry = schedule(() => {
      this.cancelRetry = null;
      void this.drain();
    }, reconnectDelay(attempts));
  }
}
