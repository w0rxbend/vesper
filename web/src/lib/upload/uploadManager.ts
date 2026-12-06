import { z } from "zod";
import { api, putUploadPart, type UploadOpen } from "../api/client.ts";
import { isTransient } from "../api/http.ts";
import type { ListedPart, MessageFile, OpenedUpload, SignedParts } from "../api/schemas.ts";
import { whenOpen, type OutboxAttachment, type VesperDb } from "../store/db.ts";
import {
  PARALLEL_PARTS,
  declaredMediaType,
  fingerprintKey,
  fingerprintOf,
  planParts,
  retryPart,
  sentBytes,
  slicePart,
  type FileFingerprint,
  type PartRetry,
  type PartSpan,
} from "./parts.ts";

export class FileNotHeld extends Error {
  constructor() {
    super("Choose the same file again to resume.");
    this.name = "FileNotHeld";
  }
}

export class UploadPaused extends Error {
  constructor() {
    super("Upload paused.");
    this.name = "UploadPaused";
  }
}

export class UploadCancelled extends Error {
  constructor() {
    super("Upload cancelled.");
    this.name = "UploadCancelled";
  }
}

export class UploadStopped extends Error {
  constructor() {
    super("Upload stopped.");
    this.name = "UploadStopped";
  }
}

export type SignedPart = SignedParts["parts"][number];

export type UploadClient = {
  open(request: UploadOpen, signal: AbortSignal): Promise<OpenedUpload>;
  list(uploadId: string, signal: AbortSignal): Promise<readonly ListedPart[]>;
  sign(uploadId: string, numbers: readonly number[], signal: AbortSignal): Promise<readonly SignedPart[]>;
  put(url: string, body: Blob, signal: AbortSignal): Promise<void>;
  complete(uploadId: string, messageId: string, signal: AbortSignal): Promise<MessageFile>;
  abort(uploadId: string): Promise<void>;
};

export type UploadSession = {
  readonly fingerprint: FileFingerprint;
  readonly mediaType: string;
  readonly uploadId: string | null;
  readonly partSize: number | null;
  readonly partCount: number | null;
  readonly finished: readonly number[];
  readonly state: "running" | "paused";
};

export type UploadStore = {
  read(key: string): Promise<UploadSession | undefined>;
  write(session: UploadSession): Promise<void>;
  remove(key: string): Promise<void>;
};

export type UploadManagerDeps = {
  readonly store: UploadStore;
  readonly client: UploadClient;
  readonly wait: (delayMs: number, signal: AbortSignal) => Promise<void>;
  readonly random: () => number;
  readonly partAttempts: number;
};

/** Tries one part this many times before the outbox waits and asks again. */
export const PART_ATTEMPTS = 5;

export type UploadView = {
  readonly sentBytes: number;
  readonly totalBytes: number;
  readonly paused: boolean;
  readonly held: boolean;
  readonly missing: readonly string[];
};

const EMPTY_VIEW: UploadView = { sentBytes: 0, totalBytes: 0, paused: false, held: true, missing: [] };

type Transfer = {
  readonly key: string;
  readonly fingerprint: FileFingerprint;
  readonly messageId: string;
  readonly attachment: OutboxAttachment;
  readonly ticket: number;
  readonly signal: AbortSignal;
};

/**
 * Chunked uploads for the signed-in account. The File stays in memory; IndexedDB keeps the session
 * (fingerprint, upload id, finished part numbers) so a reload can resume without sending those parts
 * again. Room changes do not stop it: this object lives with the account, not the room screen.
 */
export class UploadManager {
  private readonly deps: UploadManagerDeps;
  private readonly files = new Map<string, File>();
  private readonly sessions = new Map<string, UploadSession>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly inflight = new Map<string, Promise<MessageFile>>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly generation = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private stopped = false;

  constructor(deps: UploadManagerDeps) {
    this.deps = deps;
  }

  hold(roomId: string, file: File): void {
    this.files.set(fingerprintKey(fingerprintOf(roomId, file)), file);
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  view(roomId: string, files: readonly OutboxAttachment[]): UploadView {
    return files.reduce((view, file) => addFileView(view, this.fileView(roomId, file)), EMPTY_VIEW);
  }

  async warm(roomId: string, files: readonly OutboxAttachment[]): Promise<void> {
    await Promise.all(files.map((file) => this.load(keyOf(roomId, file))));
    this.emit();
  }

  async transfer(roomId: string, messageId: string, attachment: OutboxAttachment): Promise<MessageFile> {
    const key = keyOf(roomId, attachment);
    const running = this.inflight.get(key);
    if (running !== undefined) return running;
    const promise = this.run(roomId, messageId, attachment);
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }

  async pause(roomId: string, attachment: OutboxAttachment): Promise<void> {
    const key = keyOf(roomId, attachment);
    await this.enqueue(key, () => this.markPaused(roomId, attachment));
    this.controllers.get(key)?.abort();
  }

  async resume(roomId: string, attachment: OutboxAttachment): Promise<void> {
    const key = keyOf(roomId, attachment);
    await this.enqueue(key, () => this.markRunning(roomId, attachment));
  }

  /** Reloads stored sessions for another tab's progress. Skips a file this tab is sending. */
  async refreshStored(roomId: string, files: readonly OutboxAttachment[]): Promise<void> {
    let changed = false;
    for (const file of files) {
      if (await this.reloadStored(keyOf(roomId, file))) changed = true;
    }
    if (changed) this.emit();
  }

  async cancel(roomId: string, attachment: OutboxAttachment): Promise<void> {
    const key = keyOf(roomId, attachment);
    this.generation.set(key, this.ticket(key) + 1);
    const session = await this.load(key);
    this.controllers.get(key)?.abort();
    if (session?.uploadId !== null && session?.uploadId !== undefined) await this.deps.client.abort(session.uploadId);
    await this.drop(key);
  }

  /** Aborts the fetches in this tab. Sessions stay stored so the next shell can resume. */
  stop(): void {
    this.stopped = true;
    for (const controller of this.controllers.values()) controller.abort();
  }

  private async run(roomId: string, messageId: string, attachment: OutboxAttachment): Promise<MessageFile> {
    const fingerprint = fingerprintOf(roomId, attachment);
    const transfer = this.transferOf(fingerprint, messageId, attachment);
    const file = this.files.get(transfer.key);
    if (file === undefined || file.size !== attachment.size) throw new FileNotHeld();
    const controller = new AbortController();
    this.controllers.set(transfer.key, controller);
    const current = { ...transfer, signal: controller.signal };
    try {
      return await this.send(current, file);
    } catch (error) {
      throw this.settle(current, error);
    } finally {
      if (this.controllers.get(transfer.key) === controller) this.controllers.delete(transfer.key);
    }
  }

  private async send(transfer: Transfer, file: File): Promise<MessageFile> {
    let session = await this.prepare(transfer);
    session = await this.openIfNeeded(transfer, session);
    session = await this.syncFinished(transfer, session);
    await this.sendParts(transfer, file, session);
    return this.finish(transfer);
  }

  private async prepare(transfer: Transfer): Promise<UploadSession> {
    this.guard(transfer);
    const existing = await this.load(transfer.key);
    this.guard(transfer);
    if (existing?.state === "paused") throw new UploadPaused();
    if (existing !== undefined) return existing;
    return this.write(newSession(transfer), transfer.ticket);
  }

  private async openIfNeeded(transfer: Transfer, session: UploadSession): Promise<UploadSession> {
    if (session.uploadId !== null && session.partSize !== null) return session;
    const opened = await this.deps.client.open(openBody(transfer, session.mediaType), transfer.signal);
    try {
      this.guard(transfer);
    } catch (error) {
      await this.deps.client.abort(opened.id);
      throw error;
    }
    return this.enqueue(transfer.key, () => this.storeOpened(transfer, session, opened));
  }

  private async storeOpened(transfer: Transfer, session: UploadSession, opened: OpenedUpload): Promise<UploadSession> {
    const current = this.sessions.get(transfer.key) ?? session;
    if (current.uploadId !== null && current.partSize !== null) return current;
    const next = { ...current, uploadId: opened.id, partSize: opened.partSize, partCount: opened.partCount };
    return this.write(next, transfer.ticket);
  }

  private async syncFinished(transfer: Transfer, session: UploadSession): Promise<UploadSession> {
    const uploadId = session.uploadId;
    if (uploadId === null) return session;
    const policy = this.policy(transfer.signal);
    const listed = await retryPart(() => this.deps.client.list(uploadId, transfer.signal), policy);
    const finished = unionNumbers(session.finished, listed.map((part) => part.number));
    if (sameNumbers(finished, session.finished)) return session;
    return this.enqueue(transfer.key, () => this.storeFinished(transfer, session, finished));
  }

  private async storeFinished(
    transfer: Transfer,
    session: UploadSession,
    finished: readonly number[],
  ): Promise<UploadSession> {
    const current = this.sessions.get(transfer.key) ?? session;
    return this.write({ ...current, finished }, transfer.ticket);
  }

  private async sendParts(transfer: Transfer, file: File, session: UploadSession): Promise<void> {
    const partBytes = session.partSize;
    const uploadId = session.uploadId;
    if (partBytes === null || uploadId === null) throw new UploadStopped();
    const pending = planParts(file.size, partBytes).filter((span) => !session.finished.includes(span.number));
    for (let offset = 0; offset < pending.length; offset += PARALLEL_PARTS) {
      this.guard(transfer);
      const batch = pending.slice(offset, offset + PARALLEL_PARTS);
      await this.sendBatch(transfer, file, uploadId, batch);
    }
  }

  private async sendBatch(transfer: Transfer, file: File, uploadId: string, batch: readonly PartSpan[]): Promise<void> {
    const numbers = batch.map((span) => span.number);
    const policy = this.policy(transfer.signal);
    const signed = await retryPart(() => this.deps.client.sign(uploadId, numbers, transfer.signal), policy);
    await Promise.all(signed.map((target) => this.putOne(transfer, file, batch, target)));
  }

  private async putOne(transfer: Transfer, file: File, batch: readonly PartSpan[], target: SignedPart): Promise<void> {
    const span = batch.find((part) => part.number === target.number);
    if (span === undefined) throw new Error("The server sent a part that was not requested.");
    const body = slicePart(file, span);
    await retryPart(() => this.deps.client.put(target.url, body, transfer.signal), this.policy(transfer.signal));
    await this.markFinished(transfer, span.number);
  }

  private async markFinished(transfer: Transfer, number: number): Promise<void> {
    await this.enqueue(transfer.key, async () => {
      this.guardLive(transfer);
      const session = this.sessions.get(transfer.key);
      if (session === undefined || session.finished.includes(number)) return;
      const finished = [...session.finished, number].sort((left, right) => left - right);
      await this.write({ ...session, finished }, transfer.ticket);
    });
  }

  private async finish(transfer: Transfer): Promise<MessageFile> {
    this.guard(transfer);
    const uploadId = this.sessions.get(transfer.key)?.uploadId;
    if (uploadId === undefined || uploadId === null) throw new UploadStopped();
    const policy = this.policy(transfer.signal);
    const complete = () => this.deps.client.complete(uploadId, transfer.messageId, transfer.signal);
    const stored = await retryPart(complete, policy);
    await this.drop(transfer.key);
    return stored;
  }

  private policy(signal: AbortSignal): PartRetry {
    return {
      attempts: this.deps.partAttempts,
      wait: (delayMs) => this.deps.wait(delayMs, signal),
      retryable: (error) => isTransient(error) && !signal.aborted && !this.stopped,
      random: this.deps.random,
    };
  }

  private guard(transfer: Transfer): void {
    this.guardLive(transfer);
    if (this.sessions.get(transfer.key)?.state === "paused") throw new UploadPaused();
  }

  private guardLive(transfer: Transfer): void {
    if (this.stopped) throw new UploadStopped();
    if (this.ticket(transfer.key) !== transfer.ticket) throw new UploadCancelled();
  }

  private settle(transfer: Transfer, error: unknown): unknown {
    if (this.stopped) return new UploadStopped();
    if (this.ticket(transfer.key) !== transfer.ticket) return new UploadCancelled();
    if (this.sessions.get(transfer.key)?.state === "paused") return new UploadPaused();
    return error;
  }

  private transferOf(fingerprint: FileFingerprint, messageId: string, attachment: OutboxAttachment): Transfer {
    const key = fingerprintKey(fingerprint);
    return { key, fingerprint, messageId, attachment, ticket: this.ticket(key), signal: abortSignal() };
  }

  private async load(key: string): Promise<UploadSession | undefined> {
    const cached = this.sessions.get(key);
    if (cached !== undefined) return cached;
    const stored = await this.deps.store.read(key);
    if (stored !== undefined) this.sessions.set(key, stored);
    return stored;
  }

  private async write(session: UploadSession, ticket: number | null): Promise<UploadSession> {
    const key = fingerprintKey(session.fingerprint);
    await this.deps.store.write(session);
    if (ticket !== null && this.ticket(key) !== ticket) {
      await this.forgetCancelled(key, session.uploadId);
      return session;
    }
    this.sessions.set(key, session);
    this.emit();
    return session;
  }

  private async markPaused(roomId: string, attachment: OutboxAttachment): Promise<void> {
    const key = keyOf(roomId, attachment);
    const session = await this.load(key);
    if (session === undefined) {
      await this.write(pausedSession(roomId, attachment), this.ticket(key));
      return;
    }
    if (session.state === "paused") return;
    await this.write({ ...session, state: "paused" }, this.ticket(key));
  }

  private async markRunning(roomId: string, attachment: OutboxAttachment): Promise<void> {
    const key = keyOf(roomId, attachment);
    const session = await this.load(key);
    if (session === undefined || session.state === "running") return;
    await this.write({ ...session, state: "running" }, this.ticket(key));
  }

  private async reloadStored(key: string): Promise<boolean> {
    if (this.inflight.has(key)) return false;
    const stored = await this.deps.store.read(key);
    if (sameSession(this.sessions.get(key), stored)) return false;
    if (stored === undefined) this.sessions.delete(key);
    else this.sessions.set(key, stored);
    return true;
  }

  private async forgetCancelled(key: string, uploadId: string | null): Promise<void> {
    await this.drop(key);
    if (uploadId !== null) await this.deps.client.abort(uploadId);
  }

  private async drop(key: string): Promise<void> {
    this.sessions.delete(key);
    this.files.delete(key);
    await this.deps.store.remove(key);
    this.emit();
  }

  private async enqueue<T>(key: string, job: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const run = previous.then(job, job);
    this.tails.set(key, run.then(() => undefined, () => undefined));
    return run;
  }

  fileView(roomId: string, file: OutboxAttachment): UploadView {
    const key = keyOf(roomId, file);
    const session = this.sessions.get(key);
    const partBytes = session?.partSize ?? 0;
    const sent = partBytes > 0 && session !== undefined ? sentBytes(file.size, partBytes, session.finished) : 0;
    const held = this.files.has(key);
    const missing = held ? [] : [file.name];
    return { sentBytes: sent, totalBytes: file.size, paused: session?.state === "paused", held, missing };
  }

  private ticket(key: string): number {
    return this.generation.get(key) ?? 0;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export function waitForPart(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

/** The account's upload client. Part URLs are passed to fetch and are not logged. */
export const uploadClient: UploadClient = {
  open: (body, signal) => api.openUpload(body, signal),
  list: async (uploadId, signal) => (await api.listUpload(uploadId, signal)).parts,
  sign: async (uploadId, numbers, signal) => (await api.signParts(uploadId, numbers, signal)).parts,
  put: putUploadPart,
  complete: (uploadId, messageId, signal) => api.completeUpload(uploadId, messageId, signal),
  abort: async (uploadId) => {
    await api.abortUpload(uploadId);
  },
};

const UPLOAD_PREFIX = "upload:";

const sessionSchema = z.object({
  fingerprint: z.object({
    roomId: z.guid(),
    name: z.string().min(1).max(300),
    size: z.number().int().nonnegative(),
    lastModified: z.number().int().nonnegative(),
  }),
  mediaType: z.string().min(1).max(127),
  uploadId: z.guid().nullable(),
  partSize: z.number().int().positive().nullable(),
  partCount: z.number().int().positive().nullable(),
  finished: z.array(z.number().int().positive()),
  state: z.enum(["running", "paused"]),
});

export function idbUploadStore(db: VesperDb): UploadStore {
  return {
    read: (key) => readSession(db, key),
    write: (session) => writeSession(db, session),
    remove: (key) => db.delete("kv", uploadRecordKey(key)),
  };
}

function pausedSession(roomId: string, attachment: OutboxAttachment): UploadSession {
  return {
    fingerprint: fingerprintOf(roomId, attachment),
    mediaType: declaredMediaType(attachment.type),
    uploadId: null,
    partSize: null,
    partCount: null,
    finished: [],
    state: "paused",
  };
}

function newSession(transfer: Transfer): UploadSession {
  return {
    fingerprint: transfer.fingerprint,
    mediaType: declaredMediaType(transfer.attachment.type),
    uploadId: null,
    partSize: null,
    partCount: null,
    finished: [],
    state: "running",
  };
}

function openBody(transfer: Transfer, mediaType: string): UploadOpen {
  return {
    roomId: transfer.fingerprint.roomId,
    name: transfer.attachment.name,
    byteSize: transfer.attachment.size,
    mediaType,
  };
}

type NamedFile = { readonly name: string; readonly size: number; readonly lastModified: number };

function keyOf(roomId: string, file: NamedFile): string {
  return fingerprintKey(fingerprintOf(roomId, file));
}

function addFileView(view: UploadView, file: UploadView): UploadView {
  return {
    sentBytes: view.sentBytes + file.sentBytes,
    totalBytes: view.totalBytes + file.totalBytes,
    paused: view.paused || file.paused,
    held: view.held && file.held,
    missing: [...view.missing, ...file.missing],
  };
}

function unionNumbers(left: readonly number[], right: readonly number[]): readonly number[] {
  return [...new Set([...left, ...right])].sort((first, second) => first - second);
}

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((number, index) => number === right[index]);
}

function sameSession(left: UploadSession | undefined, right: UploadSession | undefined): boolean {
  if (left === undefined || right === undefined) return left === right;
  const samePlan = left.state === right.state && left.uploadId === right.uploadId && left.partSize === right.partSize;
  return samePlan && sameNumbers(left.finished, right.finished);
}

function abortSignal(): AbortSignal {
  return new AbortController().signal;
}

function abortError(): DOMException {
  return new DOMException("The upload was aborted.", "AbortError");
}

function uploadRecordKey(key: string): string {
  return `${UPLOAD_PREFIX}${key}`;
}

async function readSession(db: VesperDb, key: string): Promise<UploadSession | undefined> {
  const row = await whenOpen(undefined, () => db.get("kv", uploadRecordKey(key)));
  const parsed = sessionSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : undefined;
}

async function writeSession(db: VesperDb, session: UploadSession): Promise<void> {
  await db.put("kv", { value: session, storedAt: Date.now() }, uploadRecordKey(fingerprintKey(session.fingerprint)));
}
