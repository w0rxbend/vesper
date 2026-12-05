import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { api, queryKeys } from "../lib/api/client.ts";
import { isUnsupported } from "../lib/api/http.ts";
import type { RoomSummary } from "../lib/api/schemas.ts";
import { setUnreadTotal } from "../lib/notify/attention.ts";
import { reportBackground, useAccountData } from "./accountData.tsx";
import { useSettings } from "./settings.ts";
import { patchRoomSummary } from "./socket.tsx";

/** Quiet time before posting a read marker, so scrolling through a burst posts once. */
export const READ_DELAY_MS = 800;

/** Whether this tab is visible. */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    (notify) => {
      document.addEventListener("visibilitychange", notify);
      return () => document.removeEventListener("visibilitychange", notify);
    },
    () => document.visibilityState === "visible",
  );
}

/** Stays false for the session once the server answered that it has no read route. */
let readRouteMissing = false;

/**
 * Moves the room's read marker while the person reads. Pass the id of the newest message when it
 * is visible on screen, or null when it is not (scrolled up, log hidden). The marker is posted
 * after a short quiet time and only while the tab is visible; the room's unread count drops to
 * zero at once, and the server's `read` frame updates every other tab and device.
 */
export function useReadMarker(roomId: string, newestVisibleMessageId: string | null): void {
  const client = useQueryClient();
  const data = useAccountData();
  const visible = useDocumentVisible();
  const posted = useRef<string | null>(null);
  const reading = visible && newestVisibleMessageId !== null;

  useEffect(() => {
    if (!reading) return;
    data.readingRooms.add(roomId);
    return () => {
      data.readingRooms.delete(roomId);
    };
  }, [data, reading, roomId]);

  useEffect(() => {
    if (!reading || newestVisibleMessageId === null || newestVisibleMessageId === posted.current) return;
    const timer = setTimeout(() => {
      posted.current = newestVisibleMessageId;
      const listed = client.getQueryData<RoomSummary[]>(queryKeys.rooms)?.find((room) => room.id === roomId);
      if (listed !== undefined && listed.unreadCount === 0 && listed.lastReadMessageId === newestVisibleMessageId) return;
      patchRoomSummary(client, roomId, (room) => ({ ...room, unreadCount: 0, lastReadMessageId: newestVisibleMessageId }));
      if (readRouteMissing) return;
      api.markRead(roomId, newestVisibleMessageId).catch((error: unknown) => {
        if (isUnsupported(error)) readRouteMissing = true;
        else reportBackground(error);
      });
    }, READ_DELAY_MS);
    return () => clearTimeout(timer);
  }, [client, newestVisibleMessageId, reading, roomId]);
}

function totalUnread(rooms: readonly RoomSummary[]): number {
  return rooms.reduce((sum, room) => sum + room.unreadCount, 0);
}

/** Unread messages across every room, from the server's counts plus live frames. */
export function useUnreadTotal(): number {
  const rooms = useQuery({ queryKey: queryKeys.rooms, queryFn: api.rooms, select: totalUnread });
  return rooms.data ?? 0;
}

/** Keeps the document title count and the app badge in step with the unread total. Mount once in the shell. */
export function useAttentionSync(): void {
  const total = useUnreadTotal();
  const badge = useSettings().notifications.badge;
  useEffect(() => setUnreadTotal(total, badge), [total, badge]);
  useEffect(() => () => setUnreadTotal(0, false), []);
}
