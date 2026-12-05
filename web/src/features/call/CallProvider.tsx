import { useQueryClient } from "@tanstack/react-query";
import type { Room } from "livekit-client";
import { createContext, Suspense, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSettings } from "../../app/settings.ts";
import { useSocketFrames } from "../../app/socket.tsx";
import { api, queryKeys } from "../../lib/api/client.ts";
import { ApiError, messageOf } from "../../lib/api/http.ts";
import type { CallTicket } from "../../lib/api/schemas.ts";
import type { ServerFrame } from "../../lib/socket/frames.ts";
import {
  callInRoom,
  callReducer,
  idleCall,
  type ActiveCall,
  type CallAction,
  type CallInRoom,
  type CallState,
  type CallTarget,
  type DeviceChoices,
  type FetchingTicket,
  type LiveCall,
  type PendingJoin,
} from "./callState.ts";
import { audioCapture, deviceErrorMessage, readDevicePreference, saveDevicePreference } from "./devices.ts";
import { LazyCallAudio, LazyPreJoinDialog, loadCallEngine, prefetchCallCodeWhenIdle } from "./lazyCall.tsx";

export type CallApi = {
  readonly active: ActiveCall | null;
  readonly pending: PendingJoin | null;
  /** The LiveKit room, created when the first call starts. Null until then. */
  readonly room: Room | null;
  /** A short message about the last call event (ended elsewhere, device refused). */
  readonly notice: string | null;
  openPreJoin(target: CallTarget): void;
  cancelPreJoin(): void;
  join(choices: DeviceChoices): Promise<void>;
  /**
   * Joins without the device check, for one-click calls (a favorite's call button). The click is
   * the consent; which devices start comes from the "join muted" and "camera off" settings.
   */
  startNow(target: CallTarget, choices: DeviceChoices): Promise<void>;
  leave(): Promise<void>;
  retry(): Promise<void>;
  dismissNotice(): void;
  reportDeviceError(error: unknown, kind: "audioinput" | "videoinput"): void;
};

const CallContext = createContext<CallApi | null>(null);

export function useCall(): CallApi {
  const call = use(CallContext);
  if (call === null) throw new Error("useCall needs CallProvider");
  return call;
}

/** The call in this room, when this tab is in it (asking for a ticket, live, or lost). */
export function useCallInRoom(roomId: string): CallInRoom | null {
  const { active, pending } = useCall();
  return callInRoom({ active, pending }, roomId);
}

/**
 * Owns the call state of this tab. It sits above the routes, so a call keeps running while the
 * person moves between pages. It imports no LiveKit code: the room and the call UI load on demand.
 */
export function CallProvider({ children }: { readonly children: ReactNode }) {
  const client = useQueryClient();
  const [state, setState] = useState<CallState>(idleCall);
  const [room, setRoom] = useState<Room | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Async flows and LiveKit callbacks read the latest state through this ref. It is written in
  // the same step as the state, so it is never one render behind.
  const stateRef = useRef(state);
  const roomRef = useRef<Room | null>(null);
  // The call settings at the moment of connecting (audio processing).
  const callSettings = useSettings().calls;
  const callSettingsRef = useRef(callSettings);
  useEffect(() => {
    callSettingsRef.current = callSettings;
  });

  const dispatch = useCallback((action: CallAction) => {
    const next = callReducer(stateRef.current, action);
    if (next === stateRef.current) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const reportDeviceError = useCallback((error: unknown, kind: "audioinput" | "videoinput") => {
    setNotice(deviceErrorMessage(error, kind));
  }, []);

  const ensureRoom = useCallback(async (): Promise<Room> => {
    const engine = await loadCallEngine();
    if (roomRef.current !== null) return roomRef.current;
    const created = engine.createCallRoom({
      dropped: (endedMessage) => {
        if (stateRef.current.active?.phase !== "live") return;
        if (endedMessage === null) {
          dispatch({ type: "lost", reason: "The connection to the call dropped." });
          return;
        }
        dispatch({ type: "ended" });
        setNotice(endedMessage);
      },
      deviceFailed: reportDeviceError,
    });
    roomRef.current = created;
    setRoom(created);
    return created;
  }, [dispatch, reportDeviceError]);

  const connect = useCallback(async (callRoom: Room, live: LiveCall) => {
    const engine = await loadCallEngine();
    try {
      await engine.connectCallRoom(callRoom, live.ticket);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      // Leaving or switching calls while connecting aborts this connect; that is not a failure.
      if (stateRef.current.active !== live) return;
      dispatch({ type: "lost", reason: `Could not connect to the call server. ${error.message}`.trim() });
      return;
    }
    if (stateRef.current.active !== live) return;
    dispatch({ type: "connected", live, at: Date.now() });
    const speakerId = readDevicePreference().speakerId;
    if (speakerId !== "") await callRoom.switchActiveDevice("audiooutput", speakerId).catch(() => undefined);
    await engine.publishChosenDevices(callRoom, live.mode, live.choices, reportDeviceError, audioCapture(callSettingsRef.current));
  }, [dispatch, reportDeviceError]);

  /** The call room and a ticket for `fetching`, or null after reporting why there is none. */
  const prepare = useCallback(async (fetching: FetchingTicket): Promise<{ callRoom: Room; ticket: CallTicket } | null> => {
    try {
      const callRoom = await ensureRoom();
      const ticket = fetching.intent === "start" ? await api.startCall(fetching.roomId, fetching.mode) : await api.callToken(fetching.roomId);
      return { callRoom, ticket };
    } catch (error) {
      const gone = error instanceof ApiError && error.code === "idle";
      dispatch({ type: "fetchFailed", fetching, error: gone ? null : prepareErrorMessage(error) });
      if (gone && stateRef.current.pending === null) setNotice("That call has already ended.");
      return null;
    }
  }, [dispatch, ensureRoom]);

  /** Asks for a ticket, then swaps the running call (if any) for the new one. */
  const fetchAndConnect = useCallback(async (fetching: FetchingTicket) => {
    dispatch({ type: "fetch", fetching });
    const prepared = await prepare(fetching);
    // The person may have opened the device check for another room while this request ran.
    if (prepared === null || stateRef.current.pending !== fetching) return;
    const replacing = stateRef.current.active !== null;
    dispatch({ type: "ticket", fetching, ticket: prepared.ticket });
    const live = stateRef.current.active;
    if (live?.phase !== "live") return;
    void client.invalidateQueries({ queryKey: queryKeys.room(fetching.roomId) });
    // This tab holds one LiveKit room; the old call ends only now that the new ticket is here.
    if (replacing) await prepared.callRoom.disconnect();
    await connect(prepared.callRoom, live);
  }, [client, connect, dispatch, prepare]);

  const join = useCallback(async (choices: DeviceChoices) => {
    const current = stateRef.current.pending;
    if (current?.phase !== "prejoin") return;
    saveDevicePreference({ ...readDevicePreference(), micId: choices.micId, cameraId: choices.cameraId });
    const { phase: _phase, error: _error, ...target } = current;
    await fetchAndConnect({ ...target, phase: "fetching", choices });
  }, [fetchAndConnect]);

  const startNow = useCallback(
    async (target: CallTarget, choices: DeviceChoices) => {
      await fetchAndConnect({ ...target, phase: "fetching", choices });
    },
    [fetchAndConnect],
  );

  const retry = useCallback(async () => {
    const current = stateRef.current.active;
    if (current?.phase !== "lost") return;
    const { roomId, roomName, mode, choices } = current;
    await fetchAndConnect({ roomId, roomName, mode, choices, intent: "join", phase: "fetching" });
  }, [fetchAndConnect]);

  const leave = useCallback(async () => {
    dispatch({ type: "ended" });
    await roomRef.current?.disconnect();
  }, [dispatch]);

  // The server ended the call (for example everyone else left while this tab was reconnecting to
  // LiveKit). Without this the tab would keep showing a call nobody else can join.
  // The newest call id seen per room. A late callEnded for an older call in the same room must not
  // end the call that replaced it.
  const callIdsRef = useRef(new Map<string, string>());
  const onFrame = useCallback((frame: ServerFrame) => {
    if ((frame.type === "call" || frame.type === "ring") && frame.callId !== undefined) {
      callIdsRef.current.set(frame.roomId, frame.callId);
      return;
    }
    if (frame.type !== "callEnded" || stateRef.current.active?.roomId !== frame.roomId) return;
    const known = callIdsRef.current.get(frame.roomId);
    if (known !== undefined && frame.callId !== undefined && known !== frame.callId) return;
    callIdsRef.current.delete(frame.roomId);
    dispatch({ type: "ended" });
    setNotice("The call ended.");
    void roomRef.current?.disconnect();
  }, [dispatch]);
  useSocketFrames(onFrame);

  useEffect(() => prefetchCallCodeWhenIdle(), []);
  // Signing out unmounts the provider; the call must not outlive the session.
  useEffect(() => () => void roomRef.current?.disconnect(), []);

  // Once loaded, the device check stays mounted, so closing it runs <dialog>.close() and focus
  // returns to the button that opened it.
  const [preJoinLoaded, setPreJoinLoaded] = useState(false);
  if (state.pending !== null && !preJoinLoaded) setPreJoinLoaded(true);

  const callApi = useMemo<CallApi>(
    () => ({
      active: state.active,
      pending: state.pending,
      room,
      notice,
      openPreJoin: (target) => dispatch({ type: "openPreJoin", target }),
      cancelPreJoin: () => dispatch({ type: "cancelPreJoin" }),
      join,
      startNow,
      leave,
      retry,
      dismissNotice: () => setNotice(null),
      reportDeviceError,
    }),
    [state, room, notice, dispatch, join, startNow, leave, retry, reportDeviceError],
  );

  return (
    <CallContext value={callApi}>
      {children}
      <Suspense fallback={null}>
        {preJoinLoaded ? <LazyPreJoinDialog /> : null}
        {room !== null && state.active?.phase === "live" ? <LazyCallAudio room={room} /> : null}
      </Suspense>
    </CallContext>
  );
}

/** Ticket failures come as ApiError; a TypeError means the call code itself could not download. */
function prepareErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.status === 503 ? "Calls are not available on this server right now." : messageOf(error);
  }
  if (error instanceof TypeError) return "The call could not load. Check your connection and try again.";
  throw error;
}
