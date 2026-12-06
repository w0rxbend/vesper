import { describe, expect, it } from "vitest";
import { foldSearchText, scanMessages, type LocalMessage, type ScanRequest } from "./localSearch.ts";

const ADA = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f01";
const BEA = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f02";

function scan(
  messages: readonly LocalMessage[],
  terms: ScanRequest["terms"],
): readonly { id: string; snippet: string }[] {
  return scanMessages({ requestId: 1, messages, terms, authorIds: null, hasFile: false, before: null, after: null });
}

describe("worker normalization", () => {
  it("folds case and accents to the same text", () => {
    expect(foldSearchText("Café")).toBe(foldSearchText("cafe"));
    expect(foldSearchText("ПРИВЕТ")).toBe(foldSearchText("привет"));
  });

  it("matches a quoted phrase and not the same words apart", () => {
    const messages: readonly LocalMessage[] = [
      { id: "together", authorId: ADA, body: "the night watch ended", createdAt: 2, fileNames: [] },
      { id: "apart", authorId: ADA, body: "watch the night", createdAt: 1, fileNames: [] },
    ];
    expect(scan(messages, [{ kind: "phrase", text: "night watch" }]).map((hit) => hit.id)).toEqual(["together"]);
  });

  it("prefixes only the last word", () => {
    const messages: readonly LocalMessage[] = [
      { id: "cafe-later", authorId: ADA, body: "cafe later", createdAt: 1, fileNames: [] },
      { id: "cafeteria", authorId: ADA, body: "cafeteria opens", createdAt: 2, fileNames: [] },
      { id: "later-cafe", authorId: ADA, body: "later cafe", createdAt: 3, fileNames: [] },
    ];
    const hits = scan(messages, [
      { kind: "word", text: "cafe" },
      { kind: "word", text: "lat" },
    ]);
    expect(hits.map((hit) => hit.id)).toEqual(["later-cafe", "cafe-later"]);
  });

  it("marks the match with snippet markers and no HTML", () => {
    const [hit] = scan([{ id: "menu", authorId: ADA, body: "see the café menu", createdAt: 1, fileNames: [] }], [
      { kind: "word", text: "cafe" },
    ]);
    expect(hit?.snippet).toContain("\u0002café\u0003");
    expect(hit?.snippet.includes("<mark>")).toBe(false);
  });

  it("keeps a message only when the author, file, and dates all match", () => {
    const messages: readonly LocalMessage[] = [
      { id: "early", authorId: ADA, body: "ledger", createdAt: 1_000, fileNames: ["notes.pdf"] },
      { id: "inside", authorId: ADA, body: "ledger", createdAt: 3_000, fileNames: ["notes.pdf"] },
      { id: "late", authorId: ADA, body: "ledger", createdAt: 5_000, fileNames: ["notes.pdf"] },
      { id: "other", authorId: BEA, body: "ledger", createdAt: 3_000, fileNames: ["notes.pdf"] },
      { id: "bare", authorId: ADA, body: "ledger", createdAt: 3_000, fileNames: [] },
    ];
    const hits = scanMessages({
      requestId: 1,
      messages,
      terms: [{ kind: "word", text: "ledger" }],
      authorIds: [ADA],
      hasFile: true,
      before: 4_000,
      after: 2_000,
    });
    expect(hits.map((hit) => hit.id)).toEqual(["inside"]);
  });

  it("matches a file name when the body does not", () => {
    const hits = scan([{ id: "file", authorId: ADA, body: "hello", createdAt: 1, fileNames: ["SecretLedger.pdf"] }], [
      { kind: "word", text: "secretledger" },
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.snippet).toContain("\u0002SecretLedger\u0003");
  });
});
