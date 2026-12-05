import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { api, queryKeys } from "../lib/api/client.ts";
import { ApiError, isUnauthenticated } from "../lib/api/http.ts";
import type { Account, Bookmark, Contact, Room, RoomSummary } from "../lib/api/schemas.ts";
import type { ServerFrame } from "../lib/socket/frames.ts";
import { RoomSocket, socketUrl, type SocketListener, type SocketStatus } from "../lib/socket/RoomSocket.ts";
import type { MessageCache } from "../lib/store/messageCache.ts";
import { SocketHub, type LiveSocket } from "../lib/sync/socketHub.ts";
import { reportBackground, useAccountData, wipeAccountData, type AccountData } from "./accountData.tsx";
import { notifyFrame } from "./notifications.ts";
import { attachInLog, dropFromLog, putInLog } from "./roomLog.ts";
import { useSelf } from "./session.tsx";

const SocketContext = createContext<SocketHub | null>(null);

export function useRoomSocket(): LiveSocket {
  const socket = use(SocketContext);
  if (socket === null) throw new Error("useRoomSocket needs SocketProvider");
  return socket;
}

/** Joins the room's live feed while the calling component is mounted. */
export function useRoomView(roomId: string): void {
  const socket = useRoomSocket();
  useEffect(() => socket.view(roomId), [socket, roomId]);
}

/** Calls `listener` for every valid frame. Keep the listener stable (useCallback) to avoid resubscribing. */
export function useSocketFrames(listener: (frame: ServerFrame) => void): void {
  const socket = useRoomSocket();
  useEffect(() => socket.subscribe({ frame: listener }), [socket, listener]);
}

export function useSocketStatus(): SocketStatus {
  const socket = useRoomSocket();
  return useSyncExternalStore(
    (notify) => socket.subscribe({ status: notify }),
    () => socket.status,
  );
}

/**
 * The live connection for this tab. One tab per browser owns the real socket (see SocketHub); the
 * others receive its frames. In every tab, frames update the query cache so each screen stays
 * current; the owning tab also stores them in IndexedDB first and shows notifications while no
 * tab is visible.
 */
export function SocketProvider({ children }: { readonly children: ReactNode }) {
  const client = useQueryClient();
  const data = useAccountData();
  const self = useSelf();
  const navigate = useNavigate();
  // Read through refs so a renamed account or a new navigate function never restarts the socket.
  const navigateRef = useRef(navigate);
  const selfRef = useRef(self);
  useEffect(() => {
    navigateRef.current = navigate;
    selfRef.current = self;
  });
  const [hub] = useState(
    () =>
      new SocketHub({
        tabId: data.tabId,
        lockName: `vesper-socket-${data.accountId}`,
        locks: data.locks,
        channel: data.channel,
        isVisible: () => document.visibilityState === "visible",
        createTransport: () => new RoomSocket({ url: socketUrl(window.location), open: (url) => new WebSocket(url), sessionAlive }),
        beforeFanOut: (frame) => storeFrame(data.cache, frame),
        onError: reportBackground,
      }),
  );

  useEffect(() => {
    const listener: SocketListener = {
      frame: (frame) => {
        applyFrame(client, data, selfRef.current, frame);
        if (hub.isLeader && !hub.anyTabVisible()) notifyFrame(client, data, selfRef.current, frame, (path) => void navigateRef.current(path));
      },
      status: (status) => {
        if (status !== "signed-out") return;
        client.setQueryData(queryKeys.account, null);
        wipeAccountData(client, data.accountId).catch(reportBackground);
      },
      reconnected: () => repairAfterReconnect(client, data),
    };
    const unsubscribe = hub.subscribe(listener);
    hub.start();
    const online = () => {
      hub.retryNow();
      data.outbox.drain().catch(reportBackground);
    };
    const visibility = () => {
      hub.visibilityChanged();
      if (document.visibilityState === "visible") hub.retryNow();
    };
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visibility);
      unsubscribe();
      hub.stop();
    };
  }, [client, data, hub]);

  return <SocketContext value={hub}>{children}</SocketContext>;
}

export const viewersKey = (roomId: string) => ["viewers", roomId] as const;

/** Leader only, before fan-out: the frames that change a stored log go to IndexedDB first. */
async function storeFrame(cache: MessageCache, frame: ServerFrame): Promise<void> {
  switch (frame.type) {
    case "message": {
      const { type: _type, ...message } = frame;
      await cache.write(message.roomId, { upserts: [message] });
      return;
    }
    case "file":
      await cache.attachFile(frame.messageId, {
        id: frame.id,
        originalName: frame.originalName,
        mediaType: frame.mediaType,
        ...(frame.byteSize === undefined ? {} : { byteSize: frame.byteSize }),
      });
      return;
    case "messageDeleted":
      await cache.write(frame.roomId, { deletedIds: [frame.messageId] });
      return;
    default:
      return;
  }
}

function applyFrame(client: QueryClient, data: AccountData, self: Account, frame: ServerFrame): void {
  switch (frame.type) {
    case "message": {
      const { type: _type, ...message } = frame;
      putInLog(client, message);
      const counts = message.authorId !== self.id && message.kind === "text" && !data.readingRooms.has(message.roomId);
      const known = patchRoomSummary(client, message.roomId, (room) => ({
        ...room,
        lastMessage: { authorId: message.authorId, body: message.body, kind: message.kind, createdAt: message.createdAt },
        unreadCount: counts ? Math.min(999, room.unreadCount + 1) : room.unreadCount,
      }));
      // A room this tab has not listed yet (just created or joined elsewhere).
      if (!known) void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    }
    case "file":
      attachInLog(client, frame.roomId, frame.messageId, {
        id: frame.id,
        originalName: frame.originalName,
        mediaType: frame.mediaType,
        ...(frame.byteSize === undefined ? {} : { byteSize: frame.byteSize }),
      });
      return;
    case "messageDeleted":
      dropFromLog(client, frame.roomId, frame.messageId);
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    case "read":
      patchRoomSummary(client, frame.roomId, (room) => ({ ...room, unreadCount: 0, lastReadMessageId: frame.messageId }));
      // The marker may stop short of the newest message; the server count settles it.
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    case "roster":
      client.setQueryData(viewersKey(frame.roomId), frame.accounts);
      return;
    case "call":
      patchRoom(client, frame.roomId, (room) => ({ ...room, callMode: frame.mode, call: { mode: frame.mode, participants: frame.participants } }));
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    case "callEnded":
      patchRoom(client, frame.roomId, (room) => ({ ...room, callMode: "idle", call: null }));
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    case "ring":
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    case "invite":
    case "inviteDeclined":
      void client.invalidateQueries({ queryKey: queryKeys.invites });
      return;
    case "settings":
      if (frame.version > data.settings.version) data.settings.refresh().catch(reportBackground);
      return;
    case "presence":
      applyPresence(client, frame.accountId, frame.status);
      return;
    case "error":
      // A refused room: re-read it so its page shows that it is no longer open to this account.
      if (frame.error === "denied" && frame.roomId !== undefined) {
        void client.invalidateQueries({ queryKey: queryKeys.room(frame.roomId) });
        void client.invalidateQueries({ queryKey: queryKeys.rooms });
      }
      return;
    case "token":
    case "pong":
      return;
  }
}

function applyPresence(client: QueryClient, accountId: string, presence: Contact["presence"]): void {
  client.setQueryData<Contact[]>(queryKeys.contacts, (contacts) =>
    contacts?.map((contact) => (contact.id === accountId ? { ...contact, presence } : contact)),
  );
  client.setQueryData<Bookmark[]>(queryKeys.bookmarks, (bookmarks) =>
    bookmarks?.map((row) => (row.kind === "account" && row.accountId === accountId ? { ...row, presence } : row)),
  );
}

/** Asked after repeated failed socket upgrades: only a 401 proves the session is gone. */
async function sessionAlive(): Promise<boolean> {
  try {
    await api.account();
    return true;
  } catch (error) {
    if (isUnauthenticated(error)) return false;
    if (error instanceof ApiError) return true;
    throw error;
  }
}

/** After a reconnect or a socket handover, catch up on what may have changed meanwhile. */
function repairAfterReconnect(client: QueryClient, data: AccountData): void {
  for (const roomId of data.openRooms) {
    data.revalidateRoom(roomId).catch(reportBackground);
    void client.invalidateQueries({ queryKey: queryKeys.room(roomId) });
  }
  void client.invalidateQueries({ queryKey: queryKeys.rooms });
  void client.invalidateQueries({ queryKey: queryKeys.invites });
  void client.invalidateQueries({ queryKey: queryKeys.contactRequests });
  // Presence comes only as change frames, so any missed while the socket was down are refetched here.
  void client.invalidateQueries({ queryKey: queryKeys.contacts });
  void client.invalidateQueries({ queryKey: queryKeys.bookmarks });
  data.outbox.drain().catch(reportBackground);
}

function patchRoom(client: QueryClient, roomId: string, change: (room: Room) => Room): void {
  client.setQueryData<Room>(queryKeys.room(roomId), (room) => (room === undefined ? room : change(room)));
}

/** Changes one row of the room list; returns false when the room is not listed. */
export function patchRoomSummary(client: QueryClient, roomId: string, change: (room: RoomSummary) => RoomSummary): boolean {
  let found = false;
  client.setQueryData<RoomSummary[]>(queryKeys.rooms, (rooms) =>
    rooms?.map((room) => {
      if (room.id !== roomId) return room;
      found = true;
      return change(room);
    }),
  );
  return found;
}
