import { describe, expect, it } from "vitest";
import { safeNext } from "./redirect.ts";

describe("safeNext", () => {
  it("follows a same-site path", () => {
    expect(safeNext("?next=%2Frooms%2Fabc")).toBe("/rooms/abc");
  });

  it.each(["?next=https%3A%2F%2Fevil.example", "?next=%2F%2Fevil.example", "?next=%2F%5Cevil.example", "?next=javascript:alert(1)", ""])(
    "falls back to home for %s",
    (search) => {
      expect(safeNext(search)).toBe("/");
    },
  );
});
