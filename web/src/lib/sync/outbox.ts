import { ApiError, isTransient, isUnauthenticated, messageOf } from "../api/http.ts";
import type { Message, MessageFile } from "../api/schemas.ts";
import { reconnectDelay } from "../socket/backoff.ts";
import { whenOpen, type OutboxAttachment, type OutboxEntry, type VesperDb } from "../store/db.ts";
import { fingerprintOf, sameFingerprint } from "../upload/parts.ts";
import { FileNotHeld, UploadCancelled, UploadPaused, UploadStopped } from "../upload/uploadManager.ts";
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
    all: () => whenOpen([], async () => (await db.getAll("outbox")).map(normalizeEntry)),
    get: (clientMessageId) => whenOpen(undefined, async () => normalizeStored(await db.get("outbox", clientMessageId))),
    put: async (entry) => {
      await db.put("outbox", { ...entry, files: entry.files.map(attachmentOf) });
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
  /** Keeps the File in memory for the upload manager. The outbox record stores the descriptor only. */
  readonly holdFiles?: (roomId: string, files: readonly File[]) => void;
  readonly upload: (roomId: string, messageId: string, file: OutboxAttachment) => Promise<MessageFile>;
  /** Aborts an upload session when the person discards the message. */
  readonly cancelUploads?: (roomId: string, files: readonly OutboxAttachment[]) => Promise<void> | void;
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
  /** Discarded ids. A save that loses the race with discard deletes the row again. */
  private readonly dropped = new Set<string>();
  /** Entries that stopped on purpose. A drain started while they ran must not send them again. */
  private readonly parked = new Set<string>();

  constructor(deps: OutboxDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? (() => crypto.randomUUID());
  }

  /** Stores a new message and starts sending it. Returns its clientMessageId. */
  async add(roomId: string, body: string, files: readonly File[]): Promise<string> {
    this.deps.holdFiles?.(roomId, files);
    const entry: OutboxEntry = {
      clientMessageId: this.newId(),
      roomId,
      body,
      files: files.map(attachmentOf),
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
    this.parked.delete(clientMessageId);
    await this.deps.storage.put({ ...entry, state: "queued", error: null });
    this.deps.changed();
    void this.drain();
  }

  /** The queued message that is already uploading this file, if there is one. */
  async matching(
    roomId: string,
    file: { readonly name: string; readonly size: number; readonly lastModified: number },
  ): Promise<string | undefined> {
    const print = fingerprintOf(roomId, file);
    const entries = await this.list(roomId);
    const found = entries.find((entry) => matchesFile(entry, print));
    return found?.clientMessageId;
  }

  async discard(clientMessageId: string): Promise<void> {
    this.dropped.add(clientMessageId);
    this.parked.delete(clientMessageId);
    const entry = await this.deps.storage.get(clientMessageId);
    await this.deps.storage.delete(clientMessageId);
    this.deps.changed();
    if (entry !== undefined) await this.deps.cancelUploads?.(entry.roomId, entry.files);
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
      if (entry.state === "failed" || this.parked.has(entry.clientMessageId)) continue;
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
    if (entry === undefined || entry.state === "failed" || this.dropped.has(entry.clientMessageId)) return "done";
    if (!(await this.save({ ...entry, state: "sending" }))) return "done";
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
   * so an upload that finished just before a reload is not sent again. Part progress stays in the
   * upload session: a retry of one file does not resend finished parts.
   */
  private async uploadFiles(entry: OutboxEntry, message: Message): Promise<Outcome> {
    const start = Math.max(entry.uploaded, message.files.length);
    if (start >= entry.files.length) return this.finishEntry(entry, []);
    if (!(await this.save({ ...entry, state: "uploading", uploaded: start, error: null }))) return "done";
    return this.sendFiles(entry, message, start);
  }

  private async sendFiles(entry: OutboxEntry, message: Message, start: number): Promise<Outcome> {
    const problems: string[] = [];
    for (let index = start; index < entry.files.length; index += 1) {
      const step = await this.sendFile(entry, message, index, problems);
      if (step === "wait") return "wait";
      if (step === "stop") return "done";
    }
    return this.finishEntry(entry, problems);
  }

  private async sendFile(entry: OutboxEntry, message: Message, index: number, problems: string[]): Promise<FileStep> {
    if (this.dropped.has(entry.clientMessageId)) return "stop";
    const file = entry.files[index];
    if (file === undefined) return "next";
    try {
      const stored = await this.deps.upload(entry.roomId, message.id, file);
      await this.deps.attached(entry.roomId, message.id, stored);
    } catch (error) {
      return this.fileFailed({ entry, index, file, problems }, error);
    }
    const advanced = { ...entry, state: "uploading" as const, uploaded: index + 1, error: null };
    return (await this.save(advanced)) ? "next" : "stop";
  }

  private async fileFailed(failed: FailedFile, error: unknown): Promise<FileStep> {
    if (error instanceof FileNotHeld) return this.noteMissing(failed, error.message);
    if (isStoppedUpload(error)) return this.park(failed.entry.clientMessageId);
    if (!(error instanceof ApiError)) throw error;
    if (isTransient(error) || isUnauthenticated(error)) return this.waitForFile(failed);
    failed.problems.push(`${failed.file.name} did not upload: ${messageOf(error)}`);
    const skipped = { ...failed.entry, state: "uploading" as const, uploaded: failed.index + 1, error: null };
    return (await this.save(skipped)) ? "next" : "stop";
  }

  private async noteMissing(failed: FailedFile, message: string): Promise<FileStep> {
    const noted = { ...failed.entry, state: "uploading" as const, uploaded: failed.index, error: message };
    await this.save(noted);
    return this.park(failed.entry.clientMessageId);
  }

  private park(clientMessageId: string): FileStep {
    this.parked.add(clientMessageId);
    return "stop";
  }

  private async waitForFile(failed: FailedFile): Promise<FileStep> {
    const waiting = {
      ...failed.entry,
      state: "queued" as const,
      uploaded: failed.index,
      attempts: failed.entry.attempts + 1,
      error: WAITING_MESSAGE,
    };
    await this.save(waiting);
    if (failed.problems.length > 0) this.deps.uploadFailed(failed.entry.roomId, failed.problems);
    return "wait";
  }

  private async finishEntry(entry: OutboxEntry, problems: readonly string[]): Promise<Outcome> {
    if (this.dropped.has(entry.clientMessageId)) return "done";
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

  /** False when the entry was discarded while the upload was in flight. */
  private async save(entry: OutboxEntry): Promise<boolean> {
    if (this.dropped.has(entry.clientMessageId)) return false;
    await this.deps.storage.put(entry);
    if (this.dropped.has(entry.clientMessageId)) {
      await this.deps.storage.delete(entry.clientMessageId);
      return false;
    }
    this.deps.changed();
    return true;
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

type FileStep = "next" | "wait" | "stop";

type FailedFile = {
  readonly entry: OutboxEntry;
  readonly index: number;
  readonly file: OutboxAttachment;
  readonly problems: string[];
};

function normalizeStored(entry: OutboxEntry | undefined): OutboxEntry | undefined {
  return entry === undefined ? undefined : normalizeEntry(entry);
}

function normalizeEntry(entry: OutboxEntry): OutboxEntry {
  return { ...entry, files: entry.files.flatMap((file) => keepAttachment(file)) };
}

function keepAttachment(file: unknown): readonly OutboxAttachment[] {
  const attachment = asAttachment(file);
  return attachment === null ? [] : [attachment];
}

function asAttachment(file: unknown): OutboxAttachment | null {
  if (typeof file !== "object" || file === null || !("name" in file) || !("size" in file)) return null;
  const { name, size } = file;
  if (typeof name !== "string" || typeof size !== "number" || !Number.isFinite(size)) return null;
  const lastModified = "lastModified" in file && typeof file.lastModified === "number" ? file.lastModified : 0;
  const type = "type" in file && typeof file.type === "string" ? file.type : "";
  return { name, size, lastModified, type };
}

function isStoppedUpload(error: unknown): boolean {
  return error instanceof UploadPaused || error instanceof UploadCancelled || error instanceof UploadStopped;
}

function matchesFile(entry: OutboxEntry, print: ReturnType<typeof fingerprintOf>): boolean {
  return entry.files.some((attachment) => {
    return sameFingerprint(fingerprintOf(entry.roomId, attachment), print);
  });
}

function attachmentOf(file: OutboxAttachment): OutboxAttachment {
  return { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type };
}
