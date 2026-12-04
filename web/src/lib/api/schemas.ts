import { z } from "zod";

// Every server payload passes through one of these schemas before the app reads it.
// A payload that does not match is treated as a failed request, never cast.

const id = z.guid();
const handle = z.string().regex(/^[a-z0-9_]{3,20}$/);
const displayName = z.string().min(1).max(80);

export const callModeSchema = z.enum(["idle", "ringing", "voice", "video"]);
export const liveModeSchema = z.enum(["voice", "video"]);
export type LiveMode = z.infer<typeof liveModeSchema>;

/** Timestamps may arrive as epoch milliseconds or ISO text; the app keeps milliseconds. */
const instant = z
  .union([z.number().finite().nonnegative(), z.string().min(1).max(40)])
  .transform((raw, context) => {
    const millis = typeof raw === "number" ? raw : Date.parse(raw);
    if (Number.isNaN(millis)) {
      context.addIssue({ code: "custom", message: "Unreadable time" });
      return z.NEVER;
    }
    return millis;
  });

/** Lists arrive either bare or wrapped in an object under one key. */
function listOf<T extends z.ZodType>(key: string, row: T) {
  return z.preprocess(
    (raw) => (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>)[key] : raw),
    z.array(row),
  );
}

export const accountSchema = z.object({
  id,
  email: z.string().min(3).max(254),
  handle,
  displayName,
});
export type Account = z.infer<typeof accountSchema>;

export const publicAccountSchema = z.object({ id, handle, displayName });
export type PublicAccount = z.infer<typeof publicAccountSchema>;

export const apiErrorSchema = z.object({
  error: z.string().min(1).max(60),
  message: z.string().max(400).optional(),
});

export const contactRequestSchema = z.object({
  id,
  fromId: id,
  toId: id,
  status: z.enum(["pending", "declined", "accepted"]),
  handle: handle.nullish(),
  displayName: displayName.nullish(),
});
export type ContactRequest = z.infer<typeof contactRequestSchema>;
export const contactRequestListSchema = listOf("contactRequests", contactRequestSchema);
export const contactListSchema = listOf("contacts", publicAccountSchema);
export const searchHitsSchema = listOf("accounts", publicAccountSchema);

const accountBookmarkSchema = z.object({
  id,
  accountId: id,
  handle: handle.nullish(),
  displayName: displayName.nullish(),
});
const roomBookmarkSchema = z.object({
  id,
  roomId: id,
  name: z.string().max(120).nullish(),
});
export const bookmarkSchema = z.union([
  accountBookmarkSchema.transform((row) => ({ kind: "account" as const, ...row })),
  roomBookmarkSchema.transform((row) => ({ kind: "room" as const, ...row })),
]);
export type Bookmark = z.infer<typeof bookmarkSchema>;
export const bookmarkListSchema = listOf("bookmarks", bookmarkSchema);

export const messageFileSchema = z.object({
  id,
  originalName: z.string().min(1).max(300),
  mediaType: z.string().min(3).max(255),
  byteSize: z.number().int().nonnegative().optional(),
});
export type MessageFile = z.infer<typeof messageFileSchema>;

export const deletionMarkSchema = z.object({
  id,
  requesterId: id,
  messageId: id.optional(),
  status: z.string().max(20).optional(),
});
export type DeletionMark = z.infer<typeof deletionMarkSchema>;

export const messageKindSchema = z.enum(["text", "call_started", "call_ended"]);

export const messageSchema = z.object({
  id,
  roomId: id,
  authorId: id,
  body: z.string().max(70_000),
  clientMessageId: id,
  kind: messageKindSchema,
  files: z.array(messageFileSchema).nullish().transform((files) => files ?? []),
  deletionRequest: deletionMarkSchema.nullish().transform((mark) => mark ?? null),
  createdAt: instant.nullish().transform((at) => at ?? null),
});
export type Message = z.infer<typeof messageSchema>;
export const messagePageSchema = listOf("messages", messageSchema);

export const roomCallSchema = z.object({
  mode: callModeSchema,
  participants: z.array(id),
});

export const roomSchema = z.object({
  id,
  name: z.string().min(1).max(120),
  creatorId: id,
  direct: z.boolean(),
  callMode: callModeSchema,
  members: z.array(publicAccountSchema),
  call: roomCallSchema.nullish().transform((call) => call ?? null),
});
export type Room = z.infer<typeof roomSchema>;

export const roomSummarySchema = z.object({
  id,
  name: z.string().min(1).max(120),
  kind: z.enum(["group", "direct"]),
  creatorId: id,
  memberCount: z.number().int().min(0).max(8),
  callMode: callModeSchema,
  lastMessage: z
    .object({
      authorId: id,
      body: z.string().max(70_000),
      kind: messageKindSchema,
      createdAt: instant.nullish().transform((at) => at ?? null),
    })
    .nullish()
    .transform((last) => last ?? null),
  peer: publicAccountSchema.nullish().transform((peer) => peer ?? null),
});
export type RoomSummary = z.infer<typeof roomSummarySchema>;
export const roomListSchema = listOf("rooms", roomSummarySchema);

export const createdRoomSchema = z.object({ id, name: z.string().max(120).nullish() });

export const inviteSchema = z.object({
  id,
  roomId: id,
  fromId: id,
  toId: id,
  status: z.enum(["pending", "accepted", "revoked"]),
  handle: handle.nullish(),
  displayName: displayName.nullish(),
  roomName: z.string().max(120).nullish(),
});
export type Invite = z.infer<typeof inviteSchema>;
export const inviteListSchema = listOf("invites", inviteSchema);

/** Only ws:// and wss:// reach LiveKit; anything else from the server is refused. */
export const liveKitUrlSchema = z
  .string()
  .max(2048)
  .refine((raw) => {
    if (!URL.canParse(raw)) return false;
    const protocol = new URL(raw).protocol;
    return protocol === "wss:" || protocol === "ws:";
  }, "LiveKit URL must be ws:// or wss://");

export const callTicketSchema = z.object({
  url: liveKitUrlSchema,
  token: z.string().min(20).max(8192),
  mode: liveModeSchema,
  started: z.boolean().optional(),
});
export type CallTicket = z.infer<typeof callTicketSchema>;

export const emptySchema = z.unknown();
