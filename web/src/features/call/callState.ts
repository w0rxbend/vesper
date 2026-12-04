import type { CallTicket, LiveMode } from "../../lib/api/schemas.ts";

export type CallIntent = "start" | "join";

/** What the person chose in the pre-join check. Devices start only because of these clicks. */
export type DeviceChoices = {
  readonly micOn: boolean;
  readonly cameraOn: boolean;
  readonly micId: string;
  readonly cameraId: string;
};

export type CallTarget = {
  readonly roomId: string;
  readonly roomName: string;
  readonly mode: LiveMode;
  readonly intent: CallIntent;
};

export type LiveCall = CallTarget & {
  readonly phase: "live";
  readonly ticket: CallTicket;
  readonly choices: DeviceChoices;
  readonly connectedAt: number | null;
};
export type LostCall = CallTarget & { readonly phase: "lost"; readonly choices: DeviceChoices; readonly reason: string };
/** The call this tab holds a LiveKit connection for (or held, when lost). */
export type ActiveCall = LiveCall | LostCall;

export type PreJoin = CallTarget & { readonly phase: "prejoin"; readonly error: string | null };
export type FetchingTicket = CallTarget & { readonly phase: "fetching"; readonly choices: DeviceChoices };
/** A call the person is about to join: the device check, then the ticket request. */
export type PendingJoin = PreJoin | FetchingTicket;

/**
 * The active call and the pending join are separate, so opening the device check for another
 * room never touches the running call. The running call is replaced only when the new ticket arrives.
 */
export type CallState = { readonly active: ActiveCall | null; readonly pending: PendingJoin | null };

export const idleCall: CallState = { active: null, pending: null };

export type CallAction =
  | { readonly type: "openPreJoin"; readonly target: CallTarget }
  | { readonly type: "cancelPreJoin" }
  | { readonly type: "fetch"; readonly fetching: FetchingTicket }
  /** The ticket for `fetching` arrived. Ignored when the person moved on to another target meanwhile. */
  | { readonly type: "ticket"; readonly fetching: FetchingTicket; readonly ticket: CallTicket }
  /** The ticket request failed. `error` null means the call is gone, so the device check closes. */
  | { readonly type: "fetchFailed"; readonly fetching: FetchingTicket; readonly error: string | null }
  | { readonly type: "connected"; readonly live: LiveCall; readonly at: number }
  | { readonly type: "lost"; readonly reason: string }
  /** The active call is over: left here, ended by the server, or ended by LiveKit. */
  | { readonly type: "ended" };

export function callReducer(state: CallState, action: CallAction): CallState {
  switch (action.type) {
    case "openPreJoin":
      return { ...state, pending: { ...action.target, phase: "prejoin", error: null } };
    case "cancelPreJoin":
      // A ticket request in flight cannot be cancelled from the dialog; it settles on its own.
      return state.pending?.phase === "prejoin" ? { ...state, pending: null } : state;
    case "fetch":
      return { ...state, pending: action.fetching };
    case "ticket": {
      if (state.pending !== action.fetching) return state;
      const { phase: _phase, choices, ...target } = action.fetching;
      const live: LiveCall = { ...target, mode: action.ticket.mode, phase: "live", ticket: action.ticket, choices, connectedAt: null };
      return { active: live, pending: null };
    }
    case "fetchFailed": {
      if (state.pending !== action.fetching) return state;
      if (action.error === null) return { ...state, pending: null };
      const { phase: _phase, choices: _choices, ...target } = action.fetching;
      return { ...state, pending: { ...target, phase: "prejoin", error: action.error } };
    }
    case "connected":
      return state.active === action.live ? { ...state, active: { ...action.live, connectedAt: action.at } } : state;
    case "lost":
      return state.active?.phase === "live" ? { ...state, active: { ...state.active, phase: "lost", reason: action.reason } } : state;
    case "ended":
      return state.active === null ? state : { ...state, active: null };
  }
}

/** The call in one room as this tab sees it: connected, dropped, or asking for its ticket. */
export type CallInRoom = ActiveCall | FetchingTicket;

export function callInRoom(state: CallState, roomId: string): CallInRoom | null {
  if (state.active?.roomId === roomId) return state.active;
  if (state.pending?.phase === "fetching" && state.pending.roomId === roomId) return state.pending;
  return null;
}
