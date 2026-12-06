import { describe, expect, it } from "vitest";
import type { ScanHit } from "../../lib/search/localSearch.ts";
import { advanceMatch, matchAnnouncement, preferServerHits } from "./roomSearchModel.ts";

const localHit: ScanHit = { id: "local", snippet: "saved", createdAt: 1 };
const serverHit: ScanHit = { id: "server", snippet: "found", createdAt: 2 };

describe("room search results", () => {
  it("keeps local hits until the server answers", () => {
    expect(preferServerHits([localHit], null)).toEqual([localHit]);
  });

  it("replaces local hits when the server answers, including with none", () => {
    expect(preferServerHits([localHit], [serverHit])).toEqual([serverHit]);
    expect(preferServerHits([localHit], [])).toEqual([]);
  });

  it("steps through matches and wraps", () => {
    expect(advanceMatch(null, 3, "next")).toBe(0);
    expect(advanceMatch(0, 3, "next")).toBe(1);
    expect(advanceMatch(2, 3, "next")).toBe(0);
    expect(advanceMatch(0, 3, "previous")).toBe(2);
    expect(advanceMatch(null, 0, "next")).toBeNull();
  });

  it("announces the count, and the position once a match is selected", () => {
    expect(matchAnnouncement(0, null, false)).toBe("No matches");
    expect(matchAnnouncement(1, null, false)).toBe("1 match");
    expect(matchAnnouncement(2, null, false)).toBe("2 matches");
    expect(matchAnnouncement(2, 0, false)).toBe("1 of 2");
    expect(matchAnnouncement(50, null, true)).toBe("50+ matches");
  });
});
