import { z } from "zod";
import { callModeSchema, liveKitUrlSchema, liveModeSchema, messageSchema, presenceSchema } from "../api/schemas.ts";

const id = z.guid();

const rosterFrame = z.object({
  type: z.literal("roster"),
  roomId: id,
  accounts: z.array(id),
  callMode: callModeSchema.optional(),
});
const messageFrame = messageSchema.extend({ type: z.literal("message") });
const fileFrame = z.object({
  type: z.literal("file"),
  roomId: id,
  messageId: id,
  id,
  originalName: z.string().min(1).max(300),
  mediaType: z.string().min(3).max(255),
  byteSize: z.number().int().nonnegative().optional(),
});
const callId = z.string().min(1).max(64).optional();
const ringFrame = z.object({ type: z.literal("ring"), roomId: id, callId, mode: liveModeSchema, authorId: id });
const callFrame = z.object({ type: z.literal("call"), roomId: id, callId, mode: callModeSchema, participants: z.array(id) });
const callEndedFrame = z.object({ type: z.literal("callEnded"), roomId: id, callId });
const tokenFrame = z.object({
  type: z.literal("token"),
  roomId: id,
  url: liveKitUrlSchema,
  token: z.string().min(20).max(8192),
  mode: liveModeSchema,
});
const pongFrame = z.object({ type: z.literal("pong") });
const errorFrame = z.object({
  type: z.literal("error"),
  error: z.string().max(60),
  message: z.string().max(400),
  /** The room a refused command named, when the refusal is about one room. */
  roomId: id.optional(),
  /**
   * Set on the last frame before the server closes the socket. Pekko always closes with 1000,
   * so this field, not the close event, carries the reason (4401: the session ended).
   */
  closeCode: z.number().int().optional(),
});

/** The read marker moved, on any of this account's tabs or devices. */
const readFrame = z.object({ type: z.literal("read"), roomId: id, messageId: id });
const messageDeletedFrame = z.object({ type: z.literal("messageDeleted"), roomId: id, messageId: id });
const inviteFrame = z.object({
  type: z.literal("invite"),
  inviteId: id,
  roomId: id,
  roomName: z.string().max(120),
  inviterId: id,
});
const inviteDeclinedFrame = z.object({ type: z.literal("inviteDeclined"), inviteId: id, roomId: id });
/** Settings changed elsewhere; the client refetches them. */
const settingsFrame = z.object({ type: z.literal("settings"), version: z.number().int().nonnegative() });
const presenceFrame = z.object({ type: z.literal("presence"), accountId: id, status: presenceSchema });

export const serverFrameSchema = z.discriminatedUnion("type", [
  rosterFrame,
  messageFrame,
  fileFrame,
  ringFrame,
  callFrame,
  callEndedFrame,
  tokenFrame,
  pongFrame,
  errorFrame,
  readFrame,
  messageDeletedFrame,
  inviteFrame,
  inviteDeclinedFrame,
  settingsFrame,
  presenceFrame,
]);
export type ServerFrame = z.infer<typeof serverFrameSchema>;

export type ClientCommand =
  | { readonly type: "join"; readonly roomId: string }
  | { readonly type: "leave"; readonly roomId: string }
  | { readonly type: "declineRing"; readonly roomId: string }
  | { readonly type: "acceptRing"; readonly roomId: string }
  | { readonly type: "startCall"; readonly roomId: string; readonly mode: "voice" | "video" }
  | { readonly type: "ping" };

/** A message body is at most 64 KiB of JSON, so a sane frame stays well under this. Larger text is dropped unparsed. */
const FRAME_LIMIT = 256 * 1024;

/** Parses one text frame. Unknown, oversized, or malformed frames give null and are dropped. */
export function parseFrame(text: string): ServerFrame | null {
  if (text.length > FRAME_LIMIT) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const parsed = serverFrameSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
