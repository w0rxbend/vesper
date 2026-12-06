import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { ApiError, NETWORK_ERROR } from "../api/http.ts";
import type { UploadOpen } from "../api/client.ts";
import type { ListedPart, MessageFile, OpenedUpload, SignedParts } from "../api/schemas.ts";
import { deleteAccountDb, openAccountDb, type OutboxAttachment } from "../store/db.ts";
import { reconnectDelay } from "../socket/backoff.ts";
import { fingerprintKey, fingerprintOf, partCount } from "./parts.ts";
import {
  FileNotHeld,
  UploadCancelled,
  UploadManager,
  UploadPaused,
  idbUploadStore,
  type SignedPart,
  type UploadClient,
  type UploadSession,
  type UploadStore,
} from "./uploadManager.ts";

const ROOM = "00000000-0000-4000-8000-0000000000aa";
const MESSAGE = "00000000-0000-4000-8000-0000000000bb";
const PART_BYTES = 4;

describe("upload manager", () => {
  it("sends four slices at a time and never reads the whole file", async () => {
    const { scripted, uploads } = harness(1);
    const file = sealedFile(32);

    uploads.hold(ROOM, file);
    await uploads.transfer(ROOM, MESSAGE, descriptor(file));

    expect(scripted.signed).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
    expect(scripted.maxInFlight).toBe(4);
    expect(scripted.putSizes.reduce((sum, size) => sum + size, 0)).toBe(file.size);
    expect(scripted.opened).toEqual(["video/mp4"]);
    expect(scripted.completed).toHaveLength(1);
  });

  it("retries one part with backoff and sends the other parts once", async () => {
    const { scripted, uploads, waits } = harness(3);
    const file = sealedFile(16);
    scripted.failTimes(2, 1);

    uploads.hold(ROOM, file);
    await uploads.transfer(ROOM, MESSAGE, descriptor(file));

    expect(scripted.putNumbers.filter((number) => number === 2)).toHaveLength(2);
    expect(scripted.putNumbers.filter((number) => number !== 2)).toHaveLength(3);
    expect(waits).toEqual([reconnectDelay(0, () => 0)]);
    expect(scripted.completed).toHaveLength(1);
  });

  it("resumes from IndexedDB without sending finished parts again", async () => {
    const { scripted, uploads, store } = harness(1);
    const file = sealedFile(16);
    const started = gate();
    scripted.hold = (number, signal) => holdTail(number, signal, started.open);
    uploads.hold(ROOM, file);
    const running = uploads.transfer(ROOM, MESSAGE, descriptor(file));
    await started.promise;
    await until(async () => (await store.read(fingerprintKey(fingerprintOf(ROOM, file))))?.finished.length === 2);

    await uploads.pause(ROOM, descriptor(file));
    await expect(running).rejects.toBeInstanceOf(UploadPaused);
    const again = managerFor(store, scripted, 1, []);
    again.hold(ROOM, file);
    await again.refreshStored(ROOM, [descriptor(file)]);

    expect(again.view(ROOM, [descriptor(file)]).sentBytes).toBe(8);
    scripted.hold = null;
    const alreadySent = scripted.putNumbers.length;
    await again.resume(ROOM, descriptor(file));
    await again.transfer(ROOM, MESSAGE, descriptor(file));
    const resent = scripted.putNumbers.slice(alreadySent);
    expect(resent.every((number) => number > 2)).toBe(true);
    expect(new Set(resent)).toEqual(new Set([3, 4]));
    expect(scripted.opened).toHaveLength(1);
  });

  it("pause before the first request does not open a session until resume", async () => {
    const { scripted, uploads } = harness(1);
    const file = sealedFile(16);
    uploads.hold(ROOM, file);

    await uploads.pause(ROOM, descriptor(file));
    await expect(uploads.transfer(ROOM, MESSAGE, descriptor(file))).rejects.toBeInstanceOf(UploadPaused);
    expect(scripted.opened).toEqual([]);

    await uploads.resume(ROOM, descriptor(file));
    await uploads.transfer(ROOM, MESSAGE, descriptor(file));
    expect(scripted.opened).toEqual(["video/mp4"]);
    expect(scripted.completed).toHaveLength(1);
  });

  it("cancel aborts the server session and drops the local one", async () => {
    const { scripted, uploads, store } = harness(1);
    const file = sealedFile(16);
    const started = gate();
    scripted.hold = (number, signal) => {
      void number;
      started.open();
      return waitAbort(signal);
    };
    uploads.hold(ROOM, file);
    const running = uploads.transfer(ROOM, MESSAGE, descriptor(file));
    await started.promise;

    await uploads.cancel(ROOM, descriptor(file));
    await expect(running).rejects.toBeInstanceOf(UploadCancelled);
    expect(scripted.aborted.length).toBeGreaterThan(0);
    expect(scripted.completed).toEqual([]);
    expect(await store.read(fingerprintKey(fingerprintOf(ROOM, file)))).toBeUndefined();
  });

  it("keeps a paused session in IndexedDB and does not store the file", async () => {
    const database = await openAccountDb("upload-manager");
    try {
      const store = idbUploadStore(database);
      const uploads = managerFor(store, new ScriptedUploads(), 1, []);
      const file = sealedFile(16);
      uploads.hold(ROOM, file);
      await uploads.pause(ROOM, descriptor(file));

      const key = `upload:${fingerprintKey(fingerprintOf(ROOM, file))}`;
      const row = await database.get("kv", key);
      expect(row?.value).not.toBeInstanceOf(Blob);
      const resumed = managerFor(store, new ScriptedUploads(), 1, []);
      resumed.hold(ROOM, file);
      await expect(resumed.transfer(ROOM, MESSAGE, descriptor(file))).rejects.toBeInstanceOf(UploadPaused);
    } finally {
      database.close();
      await deleteAccountDb("upload-manager");
    }
  });

  it("refuses to send when the file is not held", async () => {
    const { uploads } = harness(1);
    const file = sealedFile(16);

    await expect(uploads.transfer(ROOM, MESSAGE, descriptor(file))).rejects.toBeInstanceOf(FileNotHeld);
  });
});

class MemoryStore implements UploadStore {
  readonly rows = new Map<string, UploadSession>();

  read(key: string): Promise<UploadSession | undefined> {
    return Promise.resolve(this.rows.get(key));
  }

  write(session: UploadSession): Promise<void> {
    this.rows.set(fingerprintKey(session.fingerprint), session);
    return Promise.resolve();
  }

  remove(key: string): Promise<void> {
    this.rows.delete(key);
    return Promise.resolve();
  }
}

class ScriptedUploads {
  readonly signed: number[][] = [];
  putNumbers: number[] = [];
  readonly putSizes: number[] = [];
  readonly opened: string[] = [];
  readonly completed: string[] = [];
  readonly aborted: string[] = [];
  maxInFlight = 0;
  hold: ((number: number, signal: AbortSignal) => Promise<void>) | null = null;
  private failures = new Map<number, number>();
  private current = 0;
  private nextId = 1;

  failTimes(number: number, times: number): void {
    this.failures.set(number, times);
  }

  readonly client: UploadClient = {
    open: (request) => this.open(request),
    list: () => Promise.resolve([] as readonly ListedPart[]),
    sign: (uploadId, numbers) => this.sign(uploadId, numbers),
    put: (url, body, signal) => this.put(url, body, signal),
    complete: (uploadId) => this.complete(uploadId),
    abort: (uploadId) => this.abort(uploadId),
  };

  private open(request: UploadOpen): Promise<OpenedUpload> {
    this.opened.push(request.mediaType);
    const id = `10000000-0000-4000-8000-${(this.nextId++).toString(16).padStart(12, "0")}`;
    return Promise.resolve({ id, partSize: PART_BYTES, partCount: partCount(request.byteSize, PART_BYTES) });
  }

  private sign(uploadId: string, numbers: readonly number[]): Promise<readonly SignedPart[]> {
    this.signed.push([...numbers]);
    const parts: SignedParts["parts"] = numbers.map((number) => ({ number, url: `${uploadId}:${number}` }));
    return Promise.resolve(parts);
  }

  private async put(url: string, body: Blob, signal: AbortSignal): Promise<void> {
    const number = Number(url.slice(url.lastIndexOf(":") + 1));
    this.enter();
    this.putNumbers.push(number);
    this.putSizes.push(body.size);
    const left = this.failures.get(number) ?? 0;
    if (left > 0) {
      this.failures.set(number, left - 1);
      this.leave();
      throw new ApiError(0, NETWORK_ERROR, "offline");
    }
    await Promise.resolve();
    this.leave();
    if (this.hold !== null) await this.hold(number, signal);
  }

  private complete(uploadId: string): Promise<MessageFile> {
    this.completed.push(uploadId);
    return Promise.resolve({ id: MESSAGE, originalName: "clip.mp4", mediaType: "video/mp4" });
  }

  private abort(uploadId: string): Promise<void> {
    this.aborted.push(uploadId);
    return Promise.resolve();
  }

  private enter(): void {
    this.current += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.current);
  }

  private leave(): void {
    this.current -= 1;
  }
}

type Harness = {
  scripted: ScriptedUploads;
  uploads: UploadManager;
  waits: number[];
  store: MemoryStore;
};

function harness(partAttempts: number): Harness {
  const store = new MemoryStore();
  const waits: number[] = [];
  const scripted = new ScriptedUploads();
  const uploads = managerFor(store, scripted, partAttempts, waits);
  return { scripted, uploads, waits, store };
}

function managerFor(
  store: UploadStore,
  scripted: ScriptedUploads,
  partAttempts: number,
  waits: number[],
): UploadManager {
  return new UploadManager({
    store,
    client: scripted.client,
    wait: async (delayMs) => {
      waits.push(delayMs);
    },
    random: () => 0,
    partAttempts,
  });
}

function descriptor(file: File): OutboxAttachment {
  return { name: file.name, size: file.size, lastModified: file.lastModified, type: file.type };
}

function sealedFile(size: number): File {
  return new SealedFile(size, "clip.mp4", 90);
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

function holdTail(number: number, signal: AbortSignal, open: () => void): Promise<void> {
  if (number < 3) return Promise.resolve();
  open();
  return waitAbort(signal);
}

function waitAbort(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (): void => reject(new DOMException("The upload was aborted.", "AbortError"));
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
    void resolve;
  });
}

async function until(ready: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await ready()) return;
    await Promise.resolve();
  }
  throw new Error("timed out");
}

/** Throws if a caller reads the whole file instead of slicing it. */
class SealedFile extends File {
  constructor(size: number, name: string, lastModified: number) {
    super([new Uint8Array(size)], name, { type: "video/mp4", lastModified });
  }

  override arrayBuffer(): Promise<ArrayBuffer> {
    throw new Error("whole-file read");
  }

  override text(): Promise<string> {
    throw new Error("whole-file read");
  }

  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    throw new Error("whole-file read");
  }
}
