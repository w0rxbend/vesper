import { describe, expect, it } from "vitest";
import { attachRefusal } from "./files.ts";

describe("attachRefusal", () => {
  it("allows a file over 25 MB and still refuses an empty file and a blocked type", () => {
    const big = { name: "film.mp4", size: 26 * 1024 * 1024, type: "video/mp4" };

    expect(attachRefusal(big)).toBeNull();
    expect(attachRefusal({ name: "empty.txt", size: 0, type: "text/plain" })).toBe("empty.txt is empty.");
    expect(attachRefusal({ name: "page.html", size: 12, type: "text/html" })).toMatch(/does not store/);
  });
});
