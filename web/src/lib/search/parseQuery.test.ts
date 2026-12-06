import { describe, expect, it } from "vitest";
import { parseSearchQuery, searchableText } from "./parseQuery.ts";

describe("parseSearchQuery", () => {
  it("keeps a quoted phrase as one term", () => {
    const parsed = parseSearchQuery('night "watch word" cafe');
    expect(parsed.terms).toEqual([
      { kind: "word", text: "night" },
      { kind: "phrase", text: "watch word" },
      { kind: "word", text: "cafe" },
    ]);
    expect(parsed.text).toBe('night "watch word" cafe');
    expect(parsed.from).toBeNull();
    expect(parsed.hasFile).toBe(false);
  });

  it("reads from, has:file, before, and after as filters", () => {
    const parsed = parseSearchQuery("from:@Ada has:file before:2024-06-01 after:2024-05-01 ledger");
    expect(parsed.from).toBe("Ada");
    expect(parsed.hasFile).toBe(true);
    expect(parsed.before).toBe(Date.UTC(2024, 5, 1));
    expect(parsed.after).toBe(Date.UTC(2024, 4, 1));
    expect(parsed.terms).toEqual([{ kind: "word", text: "ledger" }]);
    expect(parsed.dateError).toBe(false);
  });

  it("reads a quoted from name", () => {
    const parsed = parseSearchQuery('from:"Ada Lovelace" notes');
    expect(parsed.from).toBe("Ada Lovelace");
    expect(parsed.terms).toEqual([{ kind: "word", text: "notes" }]);
  });

  it("keeps a filter written inside quotes as text", () => {
    const parsed = parseSearchQuery('"from:ada has:file"');
    expect(parsed.from).toBeNull();
    expect(parsed.hasFile).toBe(false);
    expect(parsed.terms).toEqual([{ kind: "phrase", text: "from:ada has:file" }]);
  });

  it("uses the last from when from is repeated", () => {
    const parsed = parseSearchQuery("from:ada from:bea hello");
    expect(parsed.from).toBe("bea");
    expect(parsed.terms).toEqual([{ kind: "word", text: "hello" }]);
  });

  it("rejects an unreadable date", () => {
    const parsed = parseSearchQuery("before:yesterday ledger");
    expect(parsed.dateError).toBe(true);
    expect(parsed.before).toBeNull();
    expect(searchableText(parsed)).toBeNull();
  });

  it("treats FTS operators as plain words", () => {
    const parsed = parseSearchQuery('quoteword NEAR * - "quote word"');
    expect(parsed.terms.map((term) => term.text)).toEqual(["quoteword", "NEAR", "*", "-", "quote word"]);
    expect(parsed.dateError).toBe(false);
  });

  it("refuses a query shorter than two characters or longer than ten terms", () => {
    expect(searchableText(parseSearchQuery("a"))).toBeNull();
    expect(searchableText(parseSearchQuery("ok"))).toBe("ok");
    const eleven = "one two three four five six seven eight nine ten eleven";
    expect(searchableText(parseSearchQuery(eleven))).toBeNull();
  });
});
