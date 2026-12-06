import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError, NETWORK_ERROR } from "../api/http.ts";
import type { Message, MessageFile } from "../api/schemas.ts";
import { deleteAccountDb, openAccountDb, type OutboxEntry, type VesperDb } from "../store/db.ts";
import { FileNotHeld } from "../upload/uploadManager.ts";
import { idbOutboxStorage, Outbox, WAITING_MESSAGE, type OutboxDeps } from "./outbox.ts";
import { FakeLocks } from "./testing.ts";

const ROOM = "00000000-0000-4000-8000-0000000000aa";
const AUTHOR = "00000000-0000-4000-8000-0000000000bb";

/** A server that stores one message per clientMessageId, like the real one. */
class FakeServer {
  readonly rows = new Map<string, Message>();
  posts: string[] = [];
  uploads: string[] = [];
  failNext: ApiError[] = [];
  failUploads: ApiError[] = [];
  private nextId = 1;

  readonly post = async (roomId: string, body: string, clientMessageId: string): Promise<Message> => {
    this.posts.push(clientMessageId);
    const failure = this.failNext.shift();
    if (failure !== undefined) throw failure;
    const known = this.rows.get(clientMessageId);
    if (known !== undefined) return known;
    const id = `30000000-0000-4000-8000-${(this.nextId++).toString(16).padStart(12, "0")}`;
    const row: Message = { id, roomId, authorId: AUTHOR, body, clientMessageId, kind: "text", files: [], deletionRequest: null, createdAt: 1 };
    this.rows.set(clientMessageId, row);
    return row;
  };

  readonly upload = async (_roomId: string, messageId: string, file: { readonly name: string }): Promise<MessageFile> => {
    const failure = this.failUploads.shift();
    if (failure !== undefined) throw failure;
    this.uploads.push(file.name);
    const stored: MessageFile = { id: `40000000-0000-4000-8000-${this.uploads.length.toString().padStart(12, "0")}`, originalName: file.name, mediaType: "text/plain" };
    for (const [key, row] of this.rows) if (row.id === messageId) this.rows.set(key, { ...row, files: [...row.files, stored] });
    return stored;
  };
}

const offline = () => new ApiError(0, NETWORK_ERROR, "Could not reach the server.");
const refused = () => new ApiError(403, "forbidden", "You are not a member of this room.");

let db: VesperDb;
let counter = 0;

beforeEach(async () => {
  db = await openAccountDb("outbox-test");
});

afterEach(async () => {
  db.close();
  await deleteAccountDb("outbox-test");
});

function makeOutbox(server: FakeServer, locks = new FakeLocks(), extra: Partial<OutboxDeps> = {}) {
  const delivered: Message[] = [];
  const problems: string[] = [];
  const outbox = new Outbox({
    storage: idbOutboxStorage(db),
    locks: locks.request,
    lockName: "outbox",
    post: server.post,
    upload: server.upload,
    delivered: async (message) => {
      delivered.push(message);
    },
    attached: async () => {},
    uploadFailed: (_roomId, list) => problems.push(...list),
    changed: () => {},
    newId: () => `50000000-0000-4000-8000-${(++counter).toString().padStart(12, "0")}`,
    ...extra,
  });
  return { outbox, delivered, problems };
}

describe("outbox", () => {
  it("sends a new message and forgets it once confirmed", async () => {
    const server = new FakeServer();
    const { outbox, delivered } = makeOutbox(server);

    const clientMessageId = await outbox.add(ROOM, "hello", []);
    await outbox.drain();

    expect(server.posts).toEqual([clientMessageId]);
    expect(delivered.map((message) => message.body)).toEqual(["hello"]);
    expect(await outbox.list()).toEqual([]);
  });

  it("keeps a message queued while offline and retries it with the same clientMessageId", async () => {
    const server = new FakeServer();
    server.failNext.push(offline());
    const { outbox, delivered } = makeOutbox(server);

    const clientMessageId = await outbox.add(ROOM, "hello", []);
    await outbox.drain();
    const [waiting] = await outbox.list();
    await outbox.drain();

    expect(waiting?.state).toBe("queued");
    expect(waiting?.error).toBe(WAITING_MESSAGE);
    expect(server.posts).toEqual([clientMessageId, clientMessageId]);
    expect(delivered).toHaveLength(1);
    expect(await outbox.list()).toEqual([]);
  });

  it("does not write a second message when the first answer was lost", async () => {
    const server = new FakeServer();
    const { outbox } = makeOutbox(server);
    const clientMessageId = await outbox.add(ROOM, "hello", []);
    await outbox.drain();
    // The server stored it, but pretend the answer never arrived: the entry is back.
    await idbOutboxStorage(db).put({ clientMessageId, roomId: ROOM, body: "hello", files: [], createdAt: 0, state: "sending", uploaded: 0, error: null, attempts: 0 });

    await outbox.drain();

    expect(server.rows.size).toBe(1);
  });

  it("marks a refused message failed, skips it on drain, and resends it on retry", async () => {
    const server = new FakeServer();
    server.failNext.push(refused());
    const { outbox } = makeOutbox(server);

    const clientMessageId = await outbox.add(ROOM, "hello", []);
    await outbox.drain();
    const [failed] = await outbox.list();
    await outbox.drain();
    const postsWhileFailed = server.posts.length;
    await outbox.retry(clientMessageId);
    await outbox.drain();

    expect(failed?.state).toBe("failed");
    expect(failed?.error).toBe("You are not a member of this room.");
    expect(postsWhileFailed).toBe(1);
    expect(server.posts).toEqual([clientMessageId, clientMessageId]);
    expect(await outbox.list()).toEqual([]);
  });

  it("finishes after a reload: a new outbox sends what the old one left", async () => {
    const server = new FakeServer();
    server.failNext.push(offline());
    const first = makeOutbox(server);
    const clientMessageId = await first.outbox.add(ROOM, "survives", []);
    await first.outbox.drain();

    const second = makeOutbox(server);
    await second.outbox.drain();

    expect(server.posts).toEqual([clientMessageId, clientMessageId]);
    expect(second.delivered.map((message) => message.body)).toEqual(["survives"]);
  });

  it("resumes uploads after the last attached file instead of uploading twice", async () => {
    const server = new FakeServer();
    let calls = 0;
    const secondUploadOffline: typeof server.upload = async (roomId, messageId, file) => {
      calls += 1;
      if (calls === 2) throw offline();
      return server.upload(roomId, messageId, file);
    };
    const { outbox } = makeOutbox(server, new FakeLocks(), { upload: secondUploadOffline });

    await outbox.add(ROOM, "two files", [new File(["a"], "a.txt"), new File(["b"], "b.txt")]);
    await outbox.drain();
    await outbox.drain();

    expect(server.uploads).toEqual(["a.txt", "b.txt"]);
    expect(await outbox.list()).toEqual([]);
  });

  it("reports files the server refuses and still delivers the message", async () => {
    const server = new FakeServer();
    server.failUploads.push(new ApiError(413, "too_large", "That is too large to send."));
    const { outbox, problems, delivered } = makeOutbox(server);

    await outbox.add(ROOM, "big", [new File(["x"], "huge.bin")]);
    await outbox.drain();

    expect(delivered).toHaveLength(1);
    expect(problems).toEqual(["huge.bin did not upload: That is too large to send."]);
    expect(await outbox.list()).toEqual([]);
  });

  it("reports a refused file even when a later file waits for a retry", async () => {
    const server = new FakeServer();
    server.failUploads.push(new ApiError(413, "too_large", "That is too large to send."), offline());
    const { outbox, problems } = makeOutbox(server);

    await outbox.add(ROOM, "mixed", [new File(["x"], "huge.bin"), new File(["b"], "b.txt")]);
    await outbox.drain();
    expect(problems).toEqual(["huge.bin did not upload: That is too large to send."]);

    await outbox.drain();
    expect(server.uploads).toEqual(["b.txt"]);
    expect(problems).toHaveLength(1);
    expect(await outbox.list()).toEqual([]);
  });

  it("two tabs draining at once send each message once", async () => {
    const server = new FakeServer();
    const locks = new FakeLocks();
    const tabA = makeOutbox(server, locks);
    const tabB = makeOutbox(server, locks);
    await idbOutboxStorage(db).put({ clientMessageId: "60000000-0000-4000-8000-000000000001", roomId: ROOM, body: "once", files: [], createdAt: 0, state: "queued", uploaded: 0, error: null, attempts: 0 });

    await Promise.all([tabA.outbox.drain(), tabB.outbox.drain()]);

    expect(server.posts).toEqual(["60000000-0000-4000-8000-000000000001"]);
    expect(tabA.delivered.length + tabB.delivered.length).toBe(1);
  });

  it("stores attachment descriptors and posts the message before the upload finishes", async () => {
    const server = new FakeServer();
    const file = new File(["hello"], "note.txt", { type: "text/plain", lastModified: 1_700_000_000_000 });
    let seen: OutboxEntry | undefined;
    const { outbox } = makeOutbox(server, new FakeLocks(), {
      upload: async (roomId, messageId, attachment) => {
        const [entry] = await idbOutboxStorage(db).all();
        seen = entry;
        expect(server.posts).toHaveLength(1);
        return server.upload(roomId, messageId, attachment);
      },
    });

    await outbox.add(ROOM, "with file", [file]);
    await outbox.drain();

    expect(seen?.state).toBe("uploading");
    expect(seen?.files[0]).toEqual({ name: "note.txt", size: 5, lastModified: 1_700_000_000_000, type: "text/plain" });
    expect(seen?.files[0]).not.toBeInstanceOf(Blob);
  });

  it("keeps the message when the file has to be chosen again and matches that fingerprint", async () => {
    const server = new FakeServer();
    const { outbox } = makeOutbox(server, new FakeLocks(), {
      upload: () => Promise.reject(new FileNotHeld()),
    });
    const file = new File(["hello"], "note.txt", { type: "text/plain", lastModified: 50 });

    const clientMessageId = await outbox.add(ROOM, "note", [file]);
    await outbox.drain();

    expect(await outbox.matching(ROOM, file)).toBe(clientMessageId);
    expect(await outbox.matching("00000000-0000-4000-8000-0000000000cc", file)).toBeUndefined();
    expect(await outbox.matching(ROOM, { name: file.name, size: file.size, lastModified: 51 })).toBeUndefined();
    const [waiting] = await outbox.list();
    expect(waiting?.state).toBe("uploading");
    expect(waiting?.error).toBe("Choose the same file again to resume.");
    expect(waiting?.files[0]).not.toBeInstanceOf(Blob);
    expect(server.posts).toEqual([clientMessageId]);
  });
});
