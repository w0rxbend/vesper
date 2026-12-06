import type { Message } from "../../lib/api/schemas.ts";
import type { PendingSend } from "./useRoomMessages.ts";

/*
  The room log as rows for the virtualized list, and the scroll arithmetic that keeps the reader's
  place: when older pages load above, when a message above is deleted, and when new messages
  arrive while the reader is at the bottom. Pure functions, so the rules are tested without a DOM.
*/

export type LogRow =
  | { readonly kind: "message"; readonly key: string; readonly message: Message; readonly grouped: boolean }
  | { readonly kind: "divider"; readonly key: `divider:${string}` }
  | { readonly kind: "pending"; readonly key: string; readonly item: PendingSend };

const GROUP_GAP_MS = 5 * 60_000;

/** Same author within five minutes, both plain text: shown without a second name line. */
export function groupedWithPrevious(previous: Message | undefined, message: Message): boolean {
  if (previous === undefined || previous.kind !== "text" || message.kind !== "text") return false;
  if (previous.authorId !== message.authorId) return false;
  if (previous.createdAt === null || message.createdAt === null) return true;
  return message.createdAt - previous.createdAt < GROUP_GAP_MS;
}

/**
 * Where the "new messages" line goes: before the first message from someone else after the read
 * marker. When the marker is not among the loaded messages but the room has unread messages, the
 * line goes before the last `unreadCount` messages from others. -1 means no line.
 *
 * With more unread than loaded there is no line yet: its place is in an older page. A line above
 * everything loaded would stay the first row as pages load and pin the view to the top.
 */
export function dividerIndex(messages: readonly Message[], lastReadId: string | null, unreadCount: number, selfId: string): number {
  if (lastReadId !== null) {
    const read = messages.findIndex((message) => message.id === lastReadId);
    if (read !== -1) return messages.findIndex((message, index) => index > read && message.authorId !== selfId && message.kind === "text");
  }
  if (unreadCount <= 0) return -1;
  let remaining = unreadCount;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.authorId === selfId || message.kind !== "text") continue;
    remaining -= 1;
    if (remaining === 0) return index;
  }
  return -1;
}

export type BuildOptions = {
  readonly messages: readonly Message[];
  readonly pending: readonly PendingSend[];
  /** Index from dividerIndex, or -1. */
  readonly divider: number;
};

/**
 * The rows in display order: messages (with the divider), then unsent messages. The "load older"
 * control is not a row: as the first row its fixed key would become the scroll anchor at the top,
 * and the view would jump to the oldest loaded message every time a page loads above.
 */
export function buildLogRows({ messages, pending, divider }: BuildOptions): readonly LogRow[] {
  const sentIds = new Set(pending.map((item) => item.clientMessageId));
  const rows: LogRow[] = [];
  let previous: Message | undefined;
  messages.forEach((message, index) => {
    // A delivered message can show briefly in both lists; the outbox copy wins until it is gone.
    if (sentIds.has(message.clientMessageId)) return;
    if (index === divider) {
      // Keyed by the message below it, so the line never keeps one key while its place changes.
      rows.push({ kind: "divider", key: `divider:${message.id}` });
      previous = undefined;
    }
    rows.push({ kind: "message", key: message.id, message, grouped: groupedWithPrevious(previous, message) });
    previous = message;
  });
  for (const item of pending) rows.push({ kind: "pending", key: `pending-${item.clientMessageId}`, item });
  return rows;
}

/** A first guess at a row's height before it is measured; measured heights replace it. */
export function estimateRowHeight(row: LogRow | undefined): number {
  if (row === undefined) return 60;
  switch (row.kind) {
    case "divider":
      return 36;
    case "pending":
      return 68;
    case "message":
      if (row.message.kind !== "text") return 44;
      if (row.message.files.length > 0) return 120 + row.message.files.length * 40;
      return (row.grouped ? 44 : 72) + Math.min(10, Math.floor(row.message.body.length / 70)) * 20;
  }
}

/**
 * Messages from others that arrived after `lastSeenKey` (the newest row the reader saw at the
 * bottom), for the "N new messages" button. Zero when that row is gone or nothing came after it.
 */
export function countUnseen(rows: readonly LogRow[], lastSeenKey: string | null, selfId: string): number {
  if (lastSeenKey === null) return 0;
  const seen = rows.findIndex((row) => row.key === lastSeenKey);
  if (seen === -1) return 0;
  return rows.slice(seen + 1).filter((row) => row.kind === "message" && row.message.authorId !== selfId).length;
}

/** The newest message row, or null. Unsent rows do not count: they are not in the log yet. */
export function lastMessageRow(rows: readonly LogRow[]): Extract<LogRow, { kind: "message" }> | null {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "message") return row;
  }
  return null;
}

/** True when a new unsent message was added at the end: the log then scrolls down to show it. */
export function addedOwnSend(previous: readonly LogRow[], next: readonly LogRow[]): boolean {
  const before = new Set(previous.filter((row) => row.kind === "pending").map((row) => row.key));
  return next.some((row) => row.kind === "pending" && !before.has(row.key));
}

/** Close enough to the end that new messages should keep the log scrolled to the bottom. */
export function isNearBottom(scrollHeight: number, scrollTop: number, clientHeight: number, threshold = 120): boolean {
  return scrollHeight - scrollTop - clientHeight < threshold;
}

type MarkerInput = { readonly atLatest: boolean; readonly newestId: string | null; readonly onLiveTail: boolean };

/**
 * The id to mark read, or null. An island that is not the live tail must not move the marker:
 * the server only moves it forward, so the unread gap would be marked read.
 */
export function markerMessageId(input: MarkerInput): string | null {
  if (!input.atLatest || !input.onLiveTail || input.newestId === null) return null;
  return input.newestId;
}
