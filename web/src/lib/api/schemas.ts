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

/*
  Round 2 fields (avatars, presence, status, unread counts) are optional and fall back to a neutral
  value when absent or unreadable, so the client keeps working against a server that has not
  shipped them yet. A bad optional field never fails the whole payload.
*/

/** Avatars are served only by this origin under /api/avatars/; any other URL is dropped. */
const avatarUrl = z
  .string()
  .max(300)
  .regex(/^\/api\/avatars\/[0-9a-fA-F-]{36}(\?v=[A-Za-z0-9_-]{1,80})?$/)
  .nullish()
  .transform((url) => url ?? null)
  .catch(null);

export const presenceSchema = z.enum(["online", "idle", "dnd", "offline"]);
export type Presence = z.infer<typeof presenceSchema>;
const presence = presenceSchema.nullish().transform((value) => value ?? null).catch(null);
const statusText = z.string().max(80).nullish().transform((text) => text ?? null).catch(null);

export const accountStatusSchema = z.enum(["online", "idle", "dnd", "invisible"]);
export type AccountStatus = z.infer<typeof accountStatusSchema>;
/** The fixed accent palette the server accepts. */
export const ACCENTS = ["#7c5cff", "#ff4d6d", "#34d399", "#ffb04a", "#38bdf8", "#f472b6", "#a3e635", "#e2e8f0"] as const;

export const accountSchema = z.object({
  id,
  email: z.string().min(3).max(254),
  handle,
  displayName,
  avatarUrl,
  status: accountStatusSchema.nullish().transform((value) => value ?? "online").catch("online"),
  statusText,
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish().transform((value) => value ?? null).catch(null),
});
export type Account = z.infer<typeof accountSchema>;

export const publicAccountSchema = z.object({ id, handle, displayName, avatarUrl });
export type PublicAccount = z.infer<typeof publicAccountSchema>;

/** A contact card: an account plus what the server shares about its presence. */
export const contactSchema = publicAccountSchema.extend({ presence, statusText });
export type Contact = z.infer<typeof contactSchema>;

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
export const contactListSchema = listOf("contacts", contactSchema);
export const searchHitsSchema = listOf("accounts", publicAccountSchema);

const accountBookmarkSchema = z.object({
  id,
  accountId: id,
  handle: handle.nullish(),
  displayName: displayName.nullish(),
  avatarUrl,
  presence,
  statusText,
  isContact: z.boolean().nullish().transform((value) => value ?? null).catch(null),
  /** The direct room with this account, null until it exists. */
  directRoomId: id.nullish().transform((value) => value ?? null).catch(null),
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

export const openedUploadSchema = z.object({
  id,
  partSize: z.number().int().positive(),
  partCount: z.number().int().positive(),
});
export type OpenedUpload = z.infer<typeof openedUploadSchema>;

export const listedPartSchema = z.object({
  number: z.number().int().positive(),
  byteSize: z.number().int().nonnegative(),
  etag: z.string().min(1).max(2048),
});
export type ListedPart = z.infer<typeof listedPartSchema>;

export const listedUploadSchema = z.object({
  id,
  byteSize: z.number().int().nonnegative(),
  partSize: z.number().int().positive(),
  parts: z.array(listedPartSchema),
});
export type ListedUpload = z.infer<typeof listedUploadSchema>;

export const signedPartsSchema = z.object({
  parts: z.array(z.object({ number: z.number().int().positive(), url: z.string().min(1).max(16_384) })),
});
export type SignedParts = z.infer<typeof signedPartsSchema>;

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

/**
 * One answer of GET /api/rooms/{id}/messages. `hasMore` and `deletedIds` come with `after`
 * requests. `hasMore` is null when the server sent a bare page without it, which is how a server
 * without delta sync answers; the client then treats the page as the newest page.
 * `hasOlder` and `hasNewer` come with `around`. Both are null on every other page.
 */
export const messageWindowSchema = z.preprocess(
  (raw) => (Array.isArray(raw) ? { messages: raw } : raw),
  z.object({
    messages: z.array(messageSchema).max(1000),
    hasMore: z.boolean().nullish().transform((value) => value ?? null),
    deletedIds: z.array(id).max(10_000).nullish().transform((ids) => ids ?? []),
    hasOlder: z.boolean().nullish().transform((value) => value ?? null),
    hasNewer: z.boolean().nullish().transform((value) => value ?? null),
  }),
);
export type MessageWindow = z.infer<typeof messageWindowSchema>;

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
  /** Messages after the read marker not written by this account, capped at 999 by the server. */
  unreadCount: z.number().int().min(0).max(999).nullish().transform((count) => count ?? 0).catch(0),
  lastReadMessageId: id.nullish().transform((value) => value ?? null).catch(null),
});
export type RoomSummary = z.infer<typeof roomSummarySchema>;
export const roomListSchema = listOf("rooms", roomSummarySchema);

export const createdRoomSchema = z.object({ id, name: z.string().max(120).nullish() });

export const inviteSchema = z.object({
  id,
  roomId: id,
  fromId: id,
  toId: id,
  status: z.enum(["pending", "accepted", "revoked", "declined"]),
  handle: handle.nullish(),
  displayName: displayName.nullish(),
  roomName: z.string().max(120).nullish(),
  inviter: z
    .object({ id, handle, displayName })
    .nullish()
    .transform((inviter) => inviter ?? null)
    .catch(null),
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

/** A hit from GET /api/search. `snippet` uses U+0002 and U+0003, never HTML. */
export const messageSearchFileSchema = z.object({
  id,
  originalName: z.string().min(1).max(300),
  snippet: z.string().max(2_000),
});

export const messageSearchHitSchema = z.object({
  id,
  room: z.object({ id, name: z.string().min(1).max(120) }),
  author: z.object({ id, handle, displayName }),
  createdAt: instant,
  kind: messageKindSchema,
  snippet: z.string().max(4_000),
  files: z.array(messageSearchFileSchema).max(10),
});
export type MessageSearchHit = z.infer<typeof messageSearchHitSchema>;

export const messageSearchPageSchema = z.object({
  hits: z.array(messageSearchHitSchema).max(50),
  hasMore: z.boolean(),
});
export type MessageSearchPage = z.infer<typeof messageSearchPageSchema>;
