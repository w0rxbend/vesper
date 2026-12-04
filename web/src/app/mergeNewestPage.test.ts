import type { InfiniteData } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { MessagePage } from "../lib/api/client.ts";
import type { Message } from "../lib/api/schemas.ts";
import { mergeNewestPage } from "./socket.tsx";

const ROOM = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f03";
const AUTHOR = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f05";

/** Message number `n`, written at time `n`, so a higher number is newer. */
function message(n: number, body = `message ${n}`): Message {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  return { id, roomId: ROOM, authorId: AUTHOR, body, clientMessageId: id, kind: "text", files: [], deletionRequest: null, createdAt: n };
}
const page = (...numbers: number[]): MessagePage => numbers.map((n) => message(n));
const log = (...pages: MessagePage[]): InfiniteData<MessagePage, string | null> => ({
  pages,
  pageParams: pages.map((_, index) => (index === 0 ? null : `cursor-${index}`)),
});
const numbersOf = (data: InfiniteData<MessagePage, string | null> | undefined) =>
  data?.pages.map((rows) => rows.map((row) => row.createdAt));

describe("mergeNewestPage", () => {
  it("adds missed messages and keeps the older pages loaded", () => {
    const merged = mergeNewestPage(log(page(6, 5, 4), page(3, 2, 1)), page(8, 7, 6, 5, 4));
    expect(numbersOf(merged)).toEqual([[8, 7, 6, 5, 4], [3, 2, 1]]);
    expect(merged?.pageParams).toEqual([null, "cursor-1"]);
  });

  it("replaces changed messages and drops ones deleted while away", () => {
    const fresh = [message(6, "edited"), message(4)];
    const merged = mergeNewestPage(log(page(6, 5, 4), page(3, 2, 1)), fresh);
    expect(numbersOf(merged)).toEqual([[6, 4], [3, 2, 1]]);
    expect(merged?.pages[0]?.[0]?.body).toBe("edited");
  });

  it("keeps a socket message that arrived while the page was read, as the newest", () => {
    const merged = mergeNewestPage(log(page(9, 6, 5)), page(7, 6, 5));
    expect(numbersOf(merged)).toEqual([[9, 7, 6, 5]]);
  });

  it("starts over from the fresh page when more than a page was missed", () => {
    const merged = mergeNewestPage(log(page(3, 2, 1)), page(9, 8, 7));
    expect(merged).toEqual({ pages: [page(9, 8, 7)], pageParams: [null] });
  });

  it("leaves a log that was never loaded alone", () => {
    expect(mergeNewestPage(undefined, page(1))).toBeUndefined();
  });
});
