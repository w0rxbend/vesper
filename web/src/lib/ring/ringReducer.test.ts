import { describe, expect, it } from "vitest";
import { initialRingState, ringReducer, RING_LIFETIME_MS, type Ring, type RingState } from "./ringReducer.ts";

const SELF = "self";
const ring = (roomId: string, receivedAt = 0, authorId = "caller"): Ring => ({ roomId, mode: "voice", authorId, receivedAt });
const withRings = (...rings: Ring[]): RingState => ({ rings });

describe("ringReducer", () => {
  it("adds a ring, newest first", () => {
    const state = ringReducer(withRings(ring("a")), { type: "ring", ring: ring("b"), selfId: SELF });
    expect(state.rings.map((entry) => entry.roomId)).toEqual(["b", "a"]);
  });

  it("keeps one ring per room", () => {
    const state = ringReducer(withRings(ring("a", 0)), { type: "ring", ring: ring("a", 5), selfId: SELF });
    expect(state.rings).toEqual([ring("a", 5)]);
  });

  it("ignores a ring the account started itself", () => {
    const state = ringReducer(initialRingState, { type: "ring", ring: ring("a", 0, SELF), selfId: SELF });
    expect(state).toBe(initialRingState);
  });

  it("clears the ring when the call ends", () => {
    expect(ringReducer(withRings(ring("a")), { type: "callEnded", roomId: "a" }).rings).toEqual([]);
  });

  it("clears the ring when answered here", () => {
    expect(ringReducer(withRings(ring("a"), ring("b")), { type: "answered", roomId: "a" }).rings).toEqual([ring("b")]);
  });

  it("clears the ring when this account joined elsewhere", () => {
    const state = withRings(ring("a"));
    expect(ringReducer(state, { type: "call", roomId: "a", participants: ["x"], selfId: SELF })).toBe(state);
    expect(ringReducer(state, { type: "call", roomId: "a", participants: ["x", SELF], selfId: SELF }).rings).toEqual([]);
  });

  it("expires rings older than the server ring timeout", () => {
    const state = withRings(ring("old", 0), ring("new", RING_LIFETIME_MS));
    expect(ringReducer(state, { type: "expire", now: RING_LIFETIME_MS + 1 }).rings.map((r) => r.roomId)).toEqual(["new"]);
  });

  it("returns the same state when nothing changes", () => {
    const state = withRings(ring("a", 10));
    expect(ringReducer(state, { type: "expire", now: 11 })).toBe(state);
    expect(ringReducer(state, { type: "callEnded", roomId: "zzz" })).toBe(state);
  });
});
