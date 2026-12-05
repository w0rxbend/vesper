import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useMatch } from "react-router";
import { useSettings, useUpdateSettings } from "../../app/settings.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import type { RoomSummary } from "../../lib/api/schemas.ts";
import { movePinned, navigationOrder, togglePinned, type RoomSort } from "./roomListModel.ts";

/** The room list, refreshed every 30 s as a safety net; socket frames keep it current between. */
export function useRooms() {
  return useQuery({ queryKey: queryKeys.rooms, queryFn: api.rooms, refetchInterval: 30_000 });
}

/** The id of the room open in the page, or null. */
export function useOpenRoomId(): string | null {
  return useMatch("/rooms/:roomId")?.params.roomId ?? null;
}

export type PinnedRooms = {
  readonly pinned: readonly string[];
  readonly sort: RoomSort;
  readonly isPinned: (roomId: string) => boolean;
  readonly toggle: (roomId: string) => void;
  readonly move: (roomId: string, toIndex: number) => void;
  /** Replaces the whole order (keyboard reorder cancel). */
  readonly restore: (order: readonly string[]) => void;
  readonly setSort: (sort: RoomSort) => void;
};

/** Pinned rooms and sort order, saved in the account settings (rooms.pinned, rooms.sort). */
export function usePinnedRooms(): PinnedRooms {
  const { pinned, sort } = useSettings().rooms;
  const update = useUpdateSettings();
  const isPinned = useCallback((roomId: string) => pinned.includes(roomId), [pinned]);
  return {
    pinned,
    sort,
    isPinned,
    toggle: (roomId) => update({ rooms: { pinned: [...togglePinned(pinned, roomId)] } }),
    move: (roomId, toIndex) => update({ rooms: { pinned: [...movePinned(pinned, roomId, toIndex)] } }),
    restore: (order) => update({ rooms: { pinned: [...order] } }),
    setSort: (next) => update({ rooms: { sort: next } }),
  };
}

/** Every room in the sidebar's order, for Alt+Up/Down and the quick switcher. */
export function useRoomOrder(): readonly RoomSummary[] {
  const rooms = useRooms();
  const { pinned, sort } = useSettings().rooms;
  return useMemo(() => navigationOrder(rooms.data ?? [], sort, pinned), [rooms.data, sort, pinned]);
}
