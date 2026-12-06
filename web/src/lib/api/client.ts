import { ApiError, NETWORK_ERROR, request } from "./http.ts";
import {
  accountSchema,
  bookmarkListSchema,
  callTicketSchema,
  contactListSchema,
  contactRequestListSchema,
  createdRoomSchema,
  deletionMarkSchema,
  emptySchema,
  inviteListSchema,
  inviteSchema,
  messageFileSchema,
  messageSchema,
  messageSearchPageSchema,
  messageWindowSchema,
  openedUploadSchema,
  listedUploadSchema,
  roomListSchema,
  roomSchema,
  searchHitsSchema,
  signedPartsSchema,
  type AccountStatus,
  type Message,
  type LiveMode,
} from "./schemas.ts";
import type { MessageSearch } from "../search/parseQuery.ts";
import { savedSettingsSchema, versionedSettingsSchema, type Settings } from "../settings/schema.ts";

// One function per server endpoint. Ids are encoded into paths; bodies are JSON.

const segment = encodeURIComponent;

function messageQuery(cursor: MessageCursor): string {
  if ("before" in cursor) return `?before=${segment(cursor.before)}`;
  if ("after" in cursor) return `?after=${segment(cursor.after)}`;
  if ("around" in cursor) return `?around=${segment(cursor.around)}`;
  return "";
}

export type MessageCursor = Readonly<
  { before: string } | { after: string } | { around: string } | Record<string, never>
>;

export type ProfileChange = Readonly<
  Partial<{ displayName: string; statusText: string; status: AccountStatus; accent: string }>
>;

export type Registration = {
  readonly email: string;
  readonly password: string;
  readonly handle: string;
  readonly displayName: string;
};

export const api = {
  account: (signal?: AbortSignal) => request("/api/account", accountSchema, { signal }),
  register: (registration: Registration) =>
    request("/api/accounts", emptySchema, { method: "POST", json: registration }),
  signIn: (email: string, password: string) =>
    request("/api/session", emptySchema, { method: "POST", json: { email, password } }),
  signOut: () => request("/api/session", emptySchema, { method: "DELETE" }),
  renameAccount: (displayName: string) =>
    request("/api/account", emptySchema, { method: "PATCH", json: { displayName } }),

  searchAccounts: (query: string, signal?: AbortSignal) =>
    request(`/api/accounts?q=${segment(query)}`, searchHitsSchema, { signal }),
  contacts: () => request("/api/contacts", contactListSchema),
  removeContact: (accountId: string) =>
    request(`/api/contacts/${segment(accountId)}`, emptySchema, { method: "DELETE" }),
  contactRequests: () => request("/api/contact-requests", contactRequestListSchema),
  requestContact: (accountId: string) =>
    request("/api/contact-requests", emptySchema, { method: "POST", json: { accountId } }),
  acceptContactRequest: (requestId: string) =>
    request(`/api/contact-requests/${segment(requestId)}/accept`, emptySchema, { method: "POST" }),
  declineContactRequest: (requestId: string) =>
    request(`/api/contact-requests/${segment(requestId)}/decline`, emptySchema, { method: "POST" }),

  bookmarks: () => request("/api/bookmarks", bookmarkListSchema),
  bookmarkAccount: (accountId: string) =>
    request("/api/bookmarks", emptySchema, { method: "POST", json: { accountId } }),
  bookmarkRoom: (roomId: string) => request("/api/bookmarks", emptySchema, { method: "POST", json: { roomId } }),
  removeBookmark: (bookmarkId: string) =>
    request(`/api/bookmarks/${segment(bookmarkId)}`, emptySchema, { method: "DELETE" }),

  rooms: () => request("/api/rooms", roomListSchema),
  room: (roomId: string) => request(`/api/rooms/${segment(roomId)}`, roomSchema),
  createRoom: (name: string) => request("/api/rooms", createdRoomSchema, { method: "POST", json: { name } }),
  openDirectRoom: (accountId: string) =>
    request("/api/rooms/direct", roomSchema, { method: "POST", json: { accountId } }),
  renameRoom: (roomId: string, name: string) =>
    request(`/api/rooms/${segment(roomId)}`, roomSchema, { method: "PATCH", json: { name } }),

  invites: () => request("/api/invites", inviteListSchema),
  inviteContact: (roomId: string, accountId: string) =>
    request(`/api/rooms/${segment(roomId)}/invites`, inviteSchema, { method: "POST", json: { accountId } }),
  acceptInvite: (inviteId: string) =>
    request(`/api/invites/${segment(inviteId)}/accept`, inviteSchema, { method: "POST" }),
  revokeInvite: (inviteId: string) =>
    request(`/api/invites/${segment(inviteId)}/revoke`, inviteSchema, { method: "POST" }),
  declineInvite: (inviteId: string) =>
    request(`/api/invites/${segment(inviteId)}/decline`, emptySchema, { method: "POST" }),

  updateProfile: (change: ProfileChange) => request("/api/account", emptySchema, { method: "PATCH", json: change }),
  /** The image is sent raw with its own content type; the server sniffs it and allows png, jpeg, or webp up to 2 MB. */
  uploadAvatar: (image: Blob) => request("/api/account/avatar", emptySchema, { method: "PUT", blob: image }),
  deleteAvatar: () => request("/api/account/avatar", emptySchema, { method: "DELETE" }),
  settings: (signal?: AbortSignal) => request("/api/account/settings", versionedSettingsSchema, { signal }),
  /** Throws ApiError 409 "conflict" with the current copy in `details` when `version` is stale. */
  saveSettings: (version: number, settings: Settings) =>
    request("/api/account/settings", savedSettingsSchema, { method: "PUT", json: { version, settings } }),

  /**
   * One window of the log. With no cursor: the newest page, newest first. With `before`: the page
   * older than that message, newest first. With `after`: up to 200 newer messages, oldest first,
   * with `hasMore` and the ids deleted since (delta sync). With `around`: 25 before, the message,
   * and 25 after, newest first, with `hasOlder` and `hasNewer`.
   */
  messages: (roomId: string, cursor: MessageCursor, signal?: AbortSignal) => {
    return request(`/api/rooms/${segment(roomId)}/messages${messageQuery(cursor)}`, messageWindowSchema, { signal });
  },
  /** Moves the read marker forward to `messageId`; the server ignores an older one. */
  markRead: (roomId: string, messageId: string) =>
    request(`/api/rooms/${segment(roomId)}/read`, emptySchema, { method: "POST", json: { messageId } }),
  postMessage: (roomId: string, body: string, clientMessageId: string) =>
    request(`/api/rooms/${segment(roomId)}/messages`, messageSchema, {
      method: "POST",
      json: { body, clientMessageId },
    }),
  uploadFile: (roomId: string, messageId: string, file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    return request(`/api/rooms/${segment(roomId)}/messages/${segment(messageId)}/files`, messageFileSchema, {
      method: "POST",
      form,
    });
  },
  openUpload: (body: UploadOpen, signal: AbortSignal) =>
    request("/api/uploads", openedUploadSchema, { method: "POST", json: body, signal }),
  listUpload: (uploadId: string, signal: AbortSignal) =>
    request(`/api/uploads/${segment(uploadId)}`, listedUploadSchema, { signal }),
  signParts: (uploadId: string, numbers: readonly number[], signal: AbortSignal) =>
    request(`/api/uploads/${segment(uploadId)}/parts`, signedPartsSchema, {
      method: "POST",
      json: { numbers },
      signal,
    }),
  completeUpload: (uploadId: string, messageId: string, signal: AbortSignal) =>
    request(`/api/uploads/${segment(uploadId)}/complete`, messageFileSchema, {
      method: "POST",
      json: { messageId },
      signal,
    }),
  abortUpload: (uploadId: string) => request(`/api/uploads/${segment(uploadId)}`, emptySchema, { method: "DELETE" }),
  deleteMessage: (messageId: string) =>
    request(`/api/messages/${segment(messageId)}`, emptySchema, { method: "DELETE" }),
  /** Messages in the caller's rooms. `q` is plain words; the server builds the FTS expression. */
  searchMessages: (query: MessageSearch, signal?: AbortSignal) =>
    request(messageSearchPath(query), messageSearchPageSchema, { signal }),
  requestDeletion: (messageId: string) =>
    request(`/api/messages/${segment(messageId)}/deletion-request`, deletionMarkSchema, { method: "POST" }),
  acceptDeletion: (requestId: string) =>
    request(`/api/deletion-requests/${segment(requestId)}/accept`, emptySchema, { method: "POST" }),
  declineDeletion: (requestId: string) =>
    request(`/api/deletion-requests/${segment(requestId)}/decline`, emptySchema, { method: "POST" }),
  cancelDeletion: (requestId: string) =>
    request(`/api/deletion-requests/${segment(requestId)}`, emptySchema, { method: "DELETE" }),

  /** Starts the call (or returns a ticket for the running one). */
  startCall: (roomId: string, mode: LiveMode) =>
    request(`/api/rooms/${segment(roomId)}/call`, callTicketSchema, { method: "POST", json: { mode } }),
  /** A ticket to join the running call; 409 "idle" when none is up. */
  callToken: (roomId: string) =>
    request(`/api/rooms/${segment(roomId)}/call/token`, callTicketSchema, { method: "POST" }),
} as const;

export const queryKeys = {
  account: ["account"] as const,
  cachedAccount: ["cached-account"] as const,
  rooms: ["rooms"] as const,
  room: (roomId: string) => ["room", roomId] as const,
  messages: (roomId: string) => ["messages", roomId] as const,
  contacts: ["contacts"] as const,
  contactRequests: ["contact-requests"] as const,
  bookmarks: ["bookmarks"] as const,
  invites: ["invites"] as const,
  settings: ["settings"] as const,
  search: (query: string) => ["search", query] as const,
  messageSearch: (roomId: string, request: MessageSearch | null) => ["message-search", roomId, request] as const,
  /** All-rooms message search. Not `search`, which is the people directory. */
  messageSearchAll: (request: MessageSearch | null) => ["message-search-all", request] as const,
};

function messageSearchPath(query: MessageSearch): string {
  const params = new URLSearchParams();
  params.set("q", query.q);
  setParam(params, "roomId", query.roomId);
  setParam(params, "authorId", query.authorId);
  if (query.hasFile) params.set("has", "file");
  setParam(params, "before", query.before);
  setParam(params, "after", query.after);
  if (query.sort !== "relevance") params.set("sort", query.sort);
  if (query.offset !== 0) params.set("offset", String(query.offset));
  return `/api/search?${params.toString()}`;
}

function setParam(params: URLSearchParams, key: string, value: string | number | null): void {
  if (value !== null) params.set(key, String(value));
}

export type UploadOpen = {
  readonly roomId: string;
  readonly name: string;
  readonly byteSize: number;
  readonly mediaType: string;
};

/**
 * Puts one part. A leading-slash URL is this server (send the session cookie). Any other URL is a
 * presigned storage URL: do not send the cookie, do not log the URL, and do not leak it as a referrer.
 */
export async function putUploadPart(url: string, body: Blob, signal: AbortSignal): Promise<void> {
  const response = await fetch(url, {
    method: "PUT",
    body,
    credentials: url.startsWith("/") ? "same-origin" : "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal,
  }).catch((error: unknown) => {
    if (isAbortError(error)) throw error;
    if (error instanceof TypeError) {
      throw new ApiError(0, NETWORK_ERROR, "Could not reach the server. Check your connection.");
    }
    throw error;
  });
  if (!response.ok) throw new ApiError(response.status, `http_${response.status}`, "A part of the upload failed.");
  await response.body?.cancel();
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/** One page of a loaded log, newest first, as the room log query holds it. */
export type MessagePage = readonly Message[];
