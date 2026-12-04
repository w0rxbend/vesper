import { describe, expect, it } from "vitest";
import type { CallTicket } from "../../lib/api/schemas.ts";
import {
  callInRoom,
  callReducer,
  idleCall,
  type CallState,
  type CallTarget,
  type DeviceChoices,
  type FetchingTicket,
  type LiveCall,
} from "./callState.ts";

const choices: DeviceChoices = { micOn: true, cameraOn: false, micId: "", cameraId: "" };
const target = (roomId: string): CallTarget => ({ roomId, roomName: `Room ${roomId}`, mode: "voice", intent: "join" });
const ticket = (roomId: string): CallTicket => ({ url: "wss://lk.test", token: `token-for-${roomId}-padding`, mode: "voice" });
const fetching = (roomId: string): FetchingTicket => ({ ...target(roomId), phase: "fetching", choices });
const live = (roomId: string): LiveCall => ({ ...target(roomId), phase: "live", ticket: ticket(roomId), choices, connectedAt: 1 });
const inCall = (roomId: string): CallState => ({ active: live(roomId), pending: null });

describe("callReducer", () => {
  it("keeps the live call and its ticket while the device check opens for another room", () => {
    const state = callReducer(inCall("a"), { type: "openPreJoin", target: target("b") });
    expect(state.active).toEqual(live("a"));
    expect(state.pending).toEqual({ ...target("b"), phase: "prejoin", error: null });
  });

  it("keeps the live call when the device check is cancelled", () => {
    const opened = callReducer(inCall("a"), { type: "openPreJoin", target: target("b") });
    expect(callReducer(opened, { type: "cancelPreJoin" })).toEqual(inCall("a"));
  });

  it("does not cancel a ticket request in flight", () => {
    const state: CallState = { active: null, pending: fetching("a") };
    expect(callReducer(state, { type: "cancelPreJoin" })).toBe(state);
  });

  it("replaces the running call only when the new ticket arrives", () => {
    const request = fetching("b");
    const asking = callReducer(inCall("a"), { type: "fetch", fetching: request });
    expect(asking.active).toEqual(live("a"));
    const switched = callReducer(asking, { type: "ticket", fetching: request, ticket: ticket("b") });
    expect(switched.pending).toBeNull();
    expect(switched.active).toMatchObject({ roomId: "b", phase: "live", ticket: ticket("b"), connectedAt: null });
  });

  it("drops a ticket for a target the person moved away from", () => {
    const request = fetching("a");
    const asking = callReducer(idleCall, { type: "fetch", fetching: request });
    const movedOn = callReducer(asking, { type: "openPreJoin", target: target("b") });
    expect(callReducer(movedOn, { type: "ticket", fetching: request, ticket: ticket("a") })).toBe(movedOn);
    expect(callReducer(movedOn, { type: "fetchFailed", fetching: request, error: "nope" })).toBe(movedOn);
  });

  it("returns to the device check with the error when the ticket request fails", () => {
    const request = fetching("a");
    const asking = callReducer(inCall("z"), { type: "fetch", fetching: request });
    const failed = callReducer(asking, { type: "fetchFailed", fetching: request, error: "Calls are off." });
    expect(failed.pending).toEqual({ ...target("a"), phase: "prejoin", error: "Calls are off." });
    expect(failed.active).toEqual(live("z"));
  });

  it("closes the device check when the call is already gone", () => {
    const request = fetching("a");
    const asking = callReducer(idleCall, { type: "fetch", fetching: request });
    expect(callReducer(asking, { type: "fetchFailed", fetching: request, error: null })).toEqual(idleCall);
  });

  it("marks only the current live call as connected", () => {
    const state = inCall("a");
    const stale = live("a");
    expect(callReducer(state, { type: "connected", live: stale, at: 5 })).toBe(state);
    expect(callReducer(state, { type: "connected", live: state.active as LiveCall, at: 5 }).active).toMatchObject({ connectedAt: 5 });
  });

  it("turns a dropped live call into a lost one and ends it on request", () => {
    const lost = callReducer(inCall("a"), { type: "lost", reason: "Dropped." });
    expect(lost.active).toMatchObject({ roomId: "a", phase: "lost", reason: "Dropped." });
    expect(callReducer(lost, { type: "ended" })).toEqual(idleCall);
  });
});

describe("callInRoom", () => {
  it("finds the active call or a ticket request for the room", () => {
    expect(callInRoom(inCall("a"), "a")?.phase).toBe("live");
    expect(callInRoom(inCall("a"), "b")).toBeNull();
    expect(callInRoom({ active: null, pending: fetching("b") }, "b")?.phase).toBe("fetching");
    expect(callInRoom({ active: null, pending: { ...target("b"), phase: "prejoin", error: null } }, "b")).toBeNull();
  });
});
