import type { LiveMode } from "../api/schemas.ts";

/** The server ends a call nobody joins within 60 s, so a ring older than that is stale. */
export const RING_LIFETIME_MS = 60_000;

export type Ring = {
  readonly roomId: string;
  readonly mode: LiveMode;
  readonly authorId: string;
  readonly receivedAt: number;
};

export type RingState = {
  /** Newest first; at most one ring per room. */
  readonly rings: readonly Ring[];
};

export type RingAction =
  | { readonly type: "ring"; readonly ring: Ring; readonly selfId: string }
  | { readonly type: "callEnded"; readonly roomId: string }
  | { readonly type: "call"; readonly roomId: string; readonly participants: readonly string[]; readonly selfId: string }
  | { readonly type: "answered"; readonly roomId: string }
  | { readonly type: "expire"; readonly now: number };

export const initialRingState: RingState = { rings: [] };

export function ringReducer(state: RingState, action: RingAction): RingState {
  switch (action.type) {
    case "ring":
      // A ring the caller started from another tab is not an incoming call.
      if (action.ring.authorId === action.selfId) return state;
      return { rings: [action.ring, ...withoutRoom(state.rings, action.ring.roomId)] };
    case "callEnded":
    case "answered":
      return removeRoom(state, action.roomId);
    case "call":
      // Joined from another tab or device: stop ringing here.
      return action.participants.includes(action.selfId) ? removeRoom(state, action.roomId) : state;
    case "expire": {
      const fresh = state.rings.filter((ring) => action.now - ring.receivedAt < RING_LIFETIME_MS);
      return fresh.length === state.rings.length ? state : { rings: fresh };
    }
  }
}

function removeRoom(state: RingState, roomId: string): RingState {
  const rings = withoutRoom(state.rings, roomId);
  return rings.length === state.rings.length ? state : { rings };
}

function withoutRoom(rings: readonly Ring[], roomId: string): readonly Ring[] {
  return rings.filter((ring) => ring.roomId !== roomId);
}
