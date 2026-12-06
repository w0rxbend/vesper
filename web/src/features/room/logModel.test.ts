import { describe, expect, it } from "vitest";
import type { Message } from "../../lib/api/schemas.ts";
import { addedOwnSend, buildLogRows, countUnseen, dividerIndex, isNearBottom, lastMessageRow, markerMessageId } from "./logModel.ts";
import type { PendingSend } from "./useRoomMessages.ts";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const ME = uuid(900);
const BOB = uuid(901);
const ROOM = uuid(950);

function message(n: number, authorId = BOB, change: Partial<Message> = {}): Message {
  return {
    id: uuid(n),
    roomId: ROOM,
    authorId,
    body: `message ${n}`,
    clientMessageId: uuid(1000 + n),
    kind: "text",
    files: [],
    deletionRequest: null,
    createdAt: n * 60_000,
    ...change,
  };
}

function pendingSend(n: number): PendingSend {
  return { clientMessageId: uuid(2000 + n), roomId: ROOM, body: `draft ${n}`, files: [], status: "sending", error: null };
}

const keys = (rows: ReturnType<typeof buildLogRows>) => rows.map((row) => row.key);

describe("new messages divider", () => {
  const log = [message(1), message(2, ME), message(3), message(4, ME), message(5), message(6)];

  it("goes before the first message from someone else after the read marker", () => {
    expect(dividerIndex(log, uuid(2), 3, ME)).toBe(2);
    expect(dividerIndex(log, uuid(3), 2, ME)).toBe(4);
  });

  it("is absent when everything after the marker is mine or nothing follows", () => {
    expect(dividerIndex([message(1), message(2, ME)], uuid(1), 0, ME)).toBe(-1);
    expect(dividerIndex(log, uuid(6), 0, ME)).toBe(-1);
  });

  it("falls back to the unread count when the marker is not loaded", () => {
    expect(dividerIndex(log, uuid(77), 2, ME)).toBe(4);
    expect(dividerIndex(log, null, 1, ME)).toBe(5);
    expect(dividerIndex(log, null, 0, ME)).toBe(-1);
  });

  it("is absent while more is unread than loaded, because its place is in an older page", () => {
    expect(dividerIndex(log, null, 40, ME)).toBe(-1);
  });

  it("ignores call lines", () => {
    const withCall = [message(1), message(2, BOB, { kind: "call_started", body: "voice" }), message(3)];
    expect(dividerIndex(withCall, uuid(1), 2, ME)).toBe(2);
  });
});

describe("log rows", () => {
  it("orders messages with the divider, then unsent messages", () => {
    const rows = buildLogRows({ messages: [message(1), message(2)], pending: [pendingSend(1)], divider: 1 });
    expect(keys(rows)).toEqual([uuid(1), `divider:${uuid(2)}`, uuid(2), `pending-${uuid(2001)}`]);
  });

  it("keeps every existing row key when an older page loads above, so the virtualizer can anchor", () => {
    const newer = [message(10), message(11), message(12)];
    const before = buildLogRows({ messages: newer, pending: [], divider: 2 });
    const after = buildLogRows({ messages: [message(7), message(8), message(9), ...newer], pending: [], divider: 5 });
    expect(keys(after).slice(-keys(before).length)).toEqual(keys(before));
    expect(keys(after).slice(0, 3)).toEqual([uuid(7), uuid(8), uuid(9)]);
  });

  it("keeps the first loaded message first when an older page loads in a room with more unread than loaded", () => {
    const loaded = Array.from({ length: 50 }, (_, index) => message(100 + index));
    const older = Array.from({ length: 50 }, (_, index) => message(50 + index));
    const rowsFor = (messages: readonly Message[]) => buildLogRows({ messages, pending: [], divider: dividerIndex(messages, null, 999, ME) });
    const before = rowsFor(loaded);
    const after = rowsFor([...older, ...loaded]);
    expect(before[0]?.key).toBe(uuid(100));
    expect(keys(after).slice(-keys(before).length)).toEqual(keys(before));
  });

  it("groups consecutive messages of one author within five minutes, but not across the divider", () => {
    const rows = buildLogRows({
      messages: [message(1), message(2), message(3, BOB, { createdAt: 3 * 60_000 + 10 * 60_000 }), message(14)],
      pending: [],
      divider: 3,
    });
    const grouping = rows.flatMap((row) => (row.kind === "message" ? [row.grouped] : []));
    expect(grouping).toEqual([false, true, false, false]);
  });

  it("hides a delivered message while its outbox copy is still listed", () => {
    const delivered = message(5, ME, { clientMessageId: uuid(2001) });
    const rows = buildLogRows({ messages: [message(4), delivered], pending: [pendingSend(1)], divider: -1 });
    expect(keys(rows)).toEqual([uuid(4), `pending-${uuid(2001)}`]);
  });

  it("drops a deleted message without touching the keys around it", () => {
    const before = buildLogRows({ messages: [message(1), message(2), message(3)], pending: [], divider: -1 });
    const after = buildLogRows({ messages: [message(1), message(3)], pending: [], divider: -1 });
    expect(keys(after)).toEqual(keys(before).filter((key) => key !== uuid(2)));
  });
});

describe("following the end", () => {
  it("counts new messages from others after the last row seen", () => {
    const rows = buildLogRows({ messages: [message(1), message(2), message(3, ME), message(4)], pending: [], divider: -1 });
    expect(countUnseen(rows, uuid(1), ME)).toBe(2);
    expect(countUnseen(rows, uuid(4), ME)).toBe(0);
    expect(countUnseen(rows, null, ME)).toBe(0);
    expect(countUnseen(rows, uuid(99), ME)).toBe(0);
  });

  it("finds the newest message, skipping unsent rows", () => {
    const rows = buildLogRows({ messages: [message(1), message(2)], pending: [pendingSend(1)], divider: -1 });
    expect(lastMessageRow(rows)?.message.id).toBe(uuid(2));
    expect(lastMessageRow(buildLogRows({ messages: [], pending: [], divider: -1 }))).toBeNull();
  });

  it("notices a new unsent message, but not a retry of one already listed", () => {
    const base = buildLogRows({ messages: [message(1)], pending: [pendingSend(1)], divider: -1 });
    const sent = buildLogRows({ messages: [message(1)], pending: [pendingSend(1), pendingSend(2)], divider: -1 });
    const retried = buildLogRows({ messages: [message(1)], pending: [{ ...pendingSend(1), status: "failed", error: "x" }], divider: -1 });
    expect(addedOwnSend(base, sent)).toBe(true);
    expect(addedOwnSend(base, retried)).toBe(false);
    expect(addedOwnSend(sent, base)).toBe(false);
  });

  it("treats the last 120 pixels as the bottom", () => {
    expect(isNearBottom(2000, 1400, 500)).toBe(true);
    expect(isNearBottom(2000, 1300, 500)).toBe(false);
  });

  it("moves the read marker when the live tail is on screen", () => {
    expect(markerMessageId({ atLatest: true, newestId: uuid(1), onLiveTail: true })).toBe(uuid(1));
  });

  it("does not move the read marker from an island that is not the live tail", () => {
    expect(markerMessageId({ atLatest: true, newestId: uuid(1), onLiveTail: false })).toBeNull();
  });
});
