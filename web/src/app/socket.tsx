import { useQueryClient, type InfiniteData, type QueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, queryKeys, type MessagePage } from "../lib/api/client.ts";
import { ApiError, isUnauthenticated } from "../lib/api/http.ts";
import type { Message, MessageFile, Room } from "../lib/api/schemas.ts";
import type { ServerFrame } from "../lib/socket/frames.ts";
import { RoomSocket, socketUrl, type SocketListener, type SocketStatus } from "../lib/socket/RoomSocket.ts";

const SocketContext = createContext<RoomSocket | null>(null);

export function useRoomSocket(): RoomSocket {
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

/** One socket for the signed-in tab. Frames update the query cache so every screen stays current. */
export function SocketProvider({ children }: { readonly children: ReactNode }) {
  const client = useQueryClient();
  const [socket] = useState(
    () => new RoomSocket({ url: socketUrl(window.location), open: (url) => new WebSocket(url), sessionAlive }),
  );

  useEffect(() => {
    const listener: SocketListener = {
      frame: (frame) => applyFrame(client, frame),
      status: (status) => {
        if (status === "signed-out") client.setQueryData(queryKeys.account, null);
      },
      reconnected: (roomIds) => repairAfterReconnect(client, roomIds),
    };
    const unsubscribe = socket.subscribe(listener);
    socket.start();
    const retry = () => socket.retryNow();
    const retryWhenVisible = () => {
      if (document.visibilityState === "visible") socket.retryNow();
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retryWhenVisible);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retryWhenVisible);
      unsubscribe();
      socket.stop();
    };
  }, [client, socket]);

  return <SocketContext value={socket}>{children}</SocketContext>;
}

export const viewersKey = (roomId: string) => ["viewers", roomId] as const;

function applyFrame(client: QueryClient, frame: ServerFrame): void {
  switch (frame.type) {
    case "message": {
      const { type: _type, ...message } = frame;
      upsertMessage(client, message);
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      return;
    }
    case "file":
      attachFile(client, frame.roomId, frame.messageId, {
        id: frame.id,
        originalName: frame.originalName,
        mediaType: frame.mediaType,
        ...(frame.byteSize === undefined ? {} : { byteSize: frame.byteSize }),
      });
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

/** After a reconnect, re-read what may have changed while the socket was down. */
function repairAfterReconnect(client: QueryClient, roomIds: readonly string[]): void {
  for (const roomId of roomIds) {
    void repairLog(client, roomId);
    void client.invalidateQueries({ queryKey: queryKeys.room(roomId) });
  }
  void client.invalidateQueries({ queryKey: queryKeys.rooms });
  void client.invalidateQueries({ queryKey: queryKeys.invites });
  void client.invalidateQueries({ queryKey: queryKeys.contactRequests });
}

type LogData = InfiniteData<MessagePage, string | null>;

/**
 * Re-reads only the newest page of a loaded log, one request however far the person scrolled
 * back. Invalidating the infinite query would re-request every loaded page one after another.
 */
async function repairLog(client: QueryClient, roomId: string): Promise<void> {
  const key = queryKeys.messages(roomId);
  if (client.getQueryData<LogData>(key) === undefined) return;
  let fresh: MessagePage;
  try {
    fresh = await api.messages(roomId, null);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // Let the log query itself fetch and show the failure (for example, no longer a member).
    void client.invalidateQueries({ queryKey: key });
    return;
  }
  client.setQueryData<LogData>(key, (data) => mergeNewestPage(data, fresh));
}

/**
 * Folds a freshly read newest page (newest first) into the loaded log. Messages it covers are
 * replaced, new ones are added, and loaded ones it no longer lists are dropped as deleted, except
 * any written after the page was read. When the page does not reach the loaded log (more than a
 * page was missed), the log starts over from that page and older pages load again on scroll.
 */
export function mergeNewestPage(data: LogData | undefined, fresh: MessagePage): LogData | undefined {
  if (data === undefined) return data;
  const loaded = data.pages.flat();
  const oldestFresh = fresh[fresh.length - 1];
  const overlap = oldestFresh === undefined ? -1 : loaded.findIndex((row) => row.id === oldestFresh.id);
  if (overlap === -1) return { pages: [fresh], pageParams: [null] };
  const freshById = new Map(fresh.map((message) => [message.id, message]));
  const covered = new Set(loaded.slice(0, overlap + 1).map((row) => row.id));
  const readUpTo = fresh[0]?.createdAt ?? null;
  const writtenAfterRead = (row: Message) => row.createdAt !== null && readUpTo !== null && row.createdAt > readUpTo;
  const deleted = (row: Message) => covered.has(row.id) && row.createdAt !== null && !writtenAfterRead(row);
  const pages = data.pages.map((page) =>
    page.flatMap((row) => {
      const update = freshById.get(row.id);
      if (update !== undefined) return [mergeMessage(row, update)];
      return deleted(row) ? [] : [row];
    }),
  );
  const loadedIds = new Set(loaded.map((row) => row.id));
  const added = fresh.filter((message) => !loadedIds.has(message.id));
  const [newest = [], ...older] = pages;
  // Socket messages that arrived while the page was read are newer than anything it added.
  const firstRead = newest.findIndex((row) => freshById.has(row.id) || !writtenAfterRead(row));
  const lead = firstRead === -1 ? newest.length : firstRead;
  return { ...data, pages: [[...newest.slice(0, lead), ...added, ...newest.slice(lead)], ...older] };
}

function patchRoom(client: QueryClient, roomId: string, change: (room: Room) => Room): void {
  client.setQueryData<Room>(queryKeys.room(roomId), (room) => (room === undefined ? room : change(room)));
}

/** Inserts or replaces a message in the newest page of the room's log. */
export function upsertMessage(client: QueryClient, message: Message): void {
  client.setQueryData<InfiniteData<MessagePage, string | null>>(queryKeys.messages(message.roomId), (data) => {
    if (data === undefined) return data;
    const known = data.pages.some((page) => page.some((row) => row.id === message.id));
    if (known) {
      return {
        ...data,
        pages: data.pages.map((page) => page.map((row) => (row.id === message.id ? mergeMessage(row, message) : row))),
      };
    }
    const [newest = [], ...older] = data.pages;
    return { ...data, pages: [[message, ...newest], ...older] };
  });
}

/** A socket frame carries no files; keep files already attached locally. */
function mergeMessage(existing: Message, incoming: Message): Message {
  return {
    ...incoming,
    files: incoming.files.length > 0 ? incoming.files : existing.files,
    deletionRequest: incoming.deletionRequest ?? existing.deletionRequest,
  };
}

export function attachFile(client: QueryClient, roomId: string, messageId: string, file: MessageFile): void {
  client.setQueryData<InfiniteData<MessagePage, string | null>>(queryKeys.messages(roomId), (data) => {
    if (data === undefined) return data;
    return {
      ...data,
      pages: data.pages.map((page) =>
        page.map((row) =>
          row.id === messageId && !row.files.some((known) => known.id === file.id) ? { ...row, files: [...row.files, file] } : row,
        ),
      ),
    };
  });
}

export function removeMessage(client: QueryClient, roomId: string, messageId: string): void {
  client.setQueryData<InfiniteData<MessagePage, string | null>>(queryKeys.messages(roomId), (data) => {
    if (data === undefined) return data;
    return { ...data, pages: data.pages.map((page) => page.filter((row) => row.id !== messageId)) };
  });
}
