import { describe, expect, it } from "vitest";
import {
  bookmarkListSchema,
  callTicketSchema,
  contactListSchema,
  inviteListSchema,
  messagePageSchema,
  messageSearchPageSchema,
  messageWindowSchema,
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
    const parsed = { ...row, avatarUrl: null, presence: null, statusText: null };
    expect(contactListSchema.parse([row])).toEqual([parsed]);
    expect(contactListSchema.parse({ contacts: [row] })).toEqual([parsed]);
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

describe("round 2 fields", () => {
  it("reads presence, status text, and an avatar served by this origin", () => {
    const [contact] = contactListSchema.parse([
      { id: A, handle: "mira_k", displayName: "Mira", presence: "dnd", statusText: "Heads down", avatarUrl: `/api/avatars/${A}?v=${B}` },
    ]);
    expect(contact?.presence).toBe("dnd");
    expect(contact?.statusText).toBe("Heads down");
    expect(contact?.avatarUrl).toBe(`/api/avatars/${A}?v=${B}`);
  });

  it("drops an avatar URL pointing anywhere else without failing the row", () => {
    const [contact] = contactListSchema.parse([{ id: A, handle: "mira_k", displayName: "Mira", avatarUrl: "https://evil.example.com/a.png" }]);
    expect(contact?.avatarUrl).toBeNull();
  });

  it("reads unread counts and defaults them to zero for an older server", () => {
    const room = { id: R, name: "Studio", kind: "group", creatorId: A, memberCount: 2, callMode: "idle" };
    expect(roomListSchema.parse([{ ...room, unreadCount: 4, lastReadMessageId: M }])[0]?.unreadCount).toBe(4);
    expect(roomListSchema.parse([room])[0]?.unreadCount).toBe(0);
  });

  it("reads declined invites with their inviter", () => {
    const [invite] = inviteListSchema.parse([
      { id: M, roomId: R, fromId: A, toId: B, status: "declined", roomName: "Studio", inviter: { id: A, handle: "mira_k", displayName: "Mira" } },
    ]);
    expect(invite?.status).toBe("declined");
    expect(invite?.inviter?.displayName).toBe("Mira");
  });

  it("reads a delta window, and a bare page as a server without delta sync", () => {
    const delta = messageWindowSchema.parse({ messages: [message], hasMore: true, deletedIds: [A] });
    const bare = messageWindowSchema.parse([message]);
    expect(delta.hasMore).toBe(true);
    expect(delta.deletedIds).toEqual([A]);
    expect(bare.hasMore).toBeNull();
    expect(bare.deletedIds).toEqual([]);
    expect(bare.hasOlder).toBeNull();
    expect(bare.hasNewer).toBeNull();
  });

  it("keeps search snippet markers as text", () => {
    const page = messageSearchPageSchema.parse({
      hits: [
        {
          id: M,
          room: { id: R, name: "Night" },
          author: { id: A, handle: "ada", displayName: "Ada" },
          createdAt: 1_700_000_000_000,
          kind: "text",
          snippet: "alpha \u0002ledger\u0003",
          files: [{ id: B, originalName: "notes.pdf", snippet: "\u0002notes\u0003" }],
        },
      ],
      hasMore: false,
    });
    expect(page.hits[0]?.snippet).toBe("alpha \u0002ledger\u0003");
    expect(page.hits[0]?.files[0]?.snippet).toBe("\u0002notes\u0003");
  });

  it("reads the edges of an around window", () => {
    const around = messageWindowSchema.parse({ messages: [message], hasOlder: true, hasNewer: false });
    expect(around.hasOlder).toBe(true);
    expect(around.hasNewer).toBe(false);
  });

  it("parses the new socket frames", () => {
    expect(parseFrame(JSON.stringify({ type: "read", roomId: R, messageId: M }))?.type).toBe("read");
    expect(parseFrame(JSON.stringify({ type: "messageDeleted", roomId: R, messageId: M }))?.type).toBe("messageDeleted");
    expect(parseFrame(JSON.stringify({ type: "invite", inviteId: M, roomId: R, roomName: "Studio", inviterId: A }))?.type).toBe("invite");
    expect(parseFrame(JSON.stringify({ type: "inviteDeclined", inviteId: M, roomId: R }))?.type).toBe("inviteDeclined");
    expect(parseFrame(JSON.stringify({ type: "settings", version: 3 }))?.type).toBe("settings");
    expect(parseFrame(JSON.stringify({ type: "presence", accountId: A, status: "idle" }))?.type).toBe("presence");
    expect(parseFrame(JSON.stringify({ type: "presence", accountId: A, status: "invisible" }))).toBeNull();
  });
});
