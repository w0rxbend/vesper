import { describe, expect, it } from "vitest";
import {
  bookmarkListSchema,
  callTicketSchema,
  contactListSchema,
  messagePageSchema,
  roomListSchema,
  roomSchema,
} from "./schemas.ts";
import { parseFrame } from "../socket/frames.ts";

const A = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f01";
const B = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f02";
const R = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f03";
const M = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f04";

const message = { id: M, roomId: R, authorId: A, body: "hi", clientMessageId: B, kind: "text", files: [] };

describe("payload guards", () => {
  it("accepts a list bare or wrapped", () => {
    const row = { id: A, handle: "mira_k", displayName: "Mira" };
    expect(contactListSchema.parse([row])).toEqual([row]);
    expect(contactListSchema.parse({ contacts: [row] })).toEqual([row]);
  });

  it("refuses a contact with a malformed handle", () => {
    expect(contactListSchema.safeParse([{ id: A, handle: "<b>", displayName: "x" }]).success).toBe(false);
  });

  it("refuses ids that are not UUIDs", () => {
    expect(contactListSchema.safeParse([{ id: "../../etc", handle: "mira", displayName: "x" }]).success).toBe(false);
  });

  it("reads a message page and normalises optional fields", () => {
    const [parsed] = messagePageSchema.parse({ messages: [{ ...message, files: undefined }] });
    expect(parsed?.files).toEqual([]);
    expect(parsed?.deletionRequest).toBeNull();
    expect(parsed?.createdAt).toBeNull();
  });

  it("reads createdAt as epoch millis or ISO text", () => {
    const [fromNumber] = messagePageSchema.parse([{ ...message, createdAt: 1_700_000_000_000 }]);
    const [fromText] = messagePageSchema.parse([{ ...message, createdAt: "2026-12-04T10:00:00Z" }]);
    expect(fromNumber?.createdAt).toBe(1_700_000_000_000);
    expect(fromText?.createdAt).toBe(Date.parse("2026-12-04T10:00:00Z"));
  });

  it("refuses an unknown message kind", () => {
    expect(messagePageSchema.safeParse([{ ...message, kind: "html" }]).success).toBe(false);
  });

  it("reads a room with and without a call", () => {
    const room = { id: R, name: "Design", creatorId: A, direct: false, callMode: "idle", members: [] };
    expect(roomSchema.parse(room).call).toBeNull();
    const live = roomSchema.parse({ ...room, callMode: "video", call: { mode: "video", participants: [A] } });
    expect(live.call?.participants).toEqual([A]);
  });

  it("reads the rooms list", () => {
    const summary = {
      id: R,
      name: "Design",
      kind: "group",
      creatorId: A,
      memberCount: 3,
      callMode: "voice",
      lastMessage: { authorId: A, body: "hi", kind: "text", createdAt: 5 },
      peer: null,
    };
    const [parsed] = roomListSchema.parse({ rooms: [summary] });
    expect(parsed?.lastMessage?.createdAt).toBe(5);
    expect(roomListSchema.safeParse({ rooms: [{ ...summary, memberCount: 9 }] }).success).toBe(false);
  });

  it("tells account and room bookmarks apart", () => {
    const parsed = bookmarkListSchema.parse([
      { id: A, accountId: B, handle: "oleh", displayName: "Oleh" },
      { id: B, roomId: R, name: "Design" },
    ]);
    expect(parsed.map((row) => row.kind)).toEqual(["account", "room"]);
  });

  it("only accepts ws and wss LiveKit URLs", () => {
    const ticket = { url: "wss://live.example.com", token: "x".repeat(40), mode: "voice" };
    expect(callTicketSchema.safeParse(ticket).success).toBe(true);
    expect(callTicketSchema.safeParse({ ...ticket, url: "https://evil.example.com" }).success).toBe(false);
    expect(callTicketSchema.safeParse({ ...ticket, url: "javascript:alert(1)" }).success).toBe(false);
  });
});

describe("socket frames", () => {
  it("parses a ring frame", () => {
    expect(parseFrame(JSON.stringify({ type: "ring", roomId: R, mode: "video", authorId: A }))).toEqual({
      type: "ring",
      roomId: R,
      mode: "video",
      authorId: A,
    });
  });

  it("parses a message frame", () => {
    expect(parseFrame(JSON.stringify({ type: "message", ...message }))?.type).toBe("message");
  });

  it("drops unknown types, bad JSON, and oversized frames", () => {
    expect(parseFrame(JSON.stringify({ type: "eval", code: "x" }))).toBeNull();
    expect(parseFrame("{not json")).toBeNull();
    expect(parseFrame(JSON.stringify({ type: "pong", pad: "x".repeat(300_000) }))).toBeNull();
  });

  it("drops a call frame with a bad mode", () => {
    expect(parseFrame(JSON.stringify({ type: "call", roomId: R, mode: "party", participants: [] }))).toBeNull();
  });
});
