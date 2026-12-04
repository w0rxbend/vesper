import { z } from "zod";
import { request } from "./http.ts";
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
  messagePageSchema,
  messageSchema,
  roomListSchema,
  roomSchema,
  searchHitsSchema,
  type LiveMode,
} from "./schemas.ts";

// One function per server endpoint. Ids are encoded into paths; bodies are JSON.

const segment = encodeURIComponent;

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

  /** One page of the log, newest first, older than `before` when given. */
  messages: (roomId: string, before: string | null, signal?: AbortSignal) => {
    const query = before === null ? "" : `?before=${segment(before)}`;
    return request(`/api/rooms/${segment(roomId)}/messages${query}`, messagePageSchema, { signal });
  },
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
  deleteMessage: (messageId: string) =>
    request(`/api/messages/${segment(messageId)}`, emptySchema, { method: "DELETE" }),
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
  rooms: ["rooms"] as const,
  room: (roomId: string) => ["room", roomId] as const,
  messages: (roomId: string) => ["messages", roomId] as const,
  contacts: ["contacts"] as const,
  contactRequests: ["contact-requests"] as const,
  bookmarks: ["bookmarks"] as const,
  invites: ["invites"] as const,
  search: (query: string) => ["search", query] as const,
};

export type MessagePage = z.infer<typeof messagePageSchema>;
