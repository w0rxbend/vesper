import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { deleteAccountDb, openAccountDb, type VesperDb } from "../../lib/store/db.ts";
import { readRecentSearches, recentSearchesKey, rememberSearch } from "./recentSearches.ts";

const ADA = "00000000-0000-4000-8000-0000000000aa";
const BEN = "00000000-0000-4000-8000-0000000000bb";

const open: VesperDb[] = [];

afterEach(async () => {
  for (const database of open) database.close();
  open.length = 0;
  await deleteAccountDb(ADA);
  await deleteAccountDb(BEN);
});

async function database(accountId: string): Promise<VesperDb> {
  const db = await openAccountDb(accountId);
  open.push(db);
  return db;
}

describe("recent message searches", () => {
  it("stores searches on that account only", async () => {
    const ada = await database(ADA);
    const ben = await database(BEN);
    await rememberSearch(ada, "ledger");
    expect(await readRecentSearches(ada)).toEqual(["ledger"]);
    expect(await readRecentSearches(ben)).toEqual([]);
  });

  it("keeps the latest search first and drops the oldest past eight", async () => {
    const ada = await database(ADA);
    for (const word of ["one", "two", "three", "four", "five", "six", "seven", "eight"]) {
      await rememberSearch(ada, word);
    }
    await rememberSearch(ada, "nine");
    await rememberSearch(ada, "two");
    expect(await readRecentSearches(ada)).toEqual(["two", "nine", "eight", "seven", "six", "five", "four", "three"]);
  });

  it("ignores a stored value that is not a list of searches", async () => {
    const ada = await database(ADA);
    await ada.put("kv", { value: { nope: true }, storedAt: 1 }, recentSearchesKey);
    expect(await readRecentSearches(ada)).toEqual([]);
  });

  it("is removed when sign-out deletes the account database", async () => {
    const ada = await database(ADA);
    await rememberSearch(ada, "ledger");
    ada.close();
    open.pop();
    await deleteAccountDb(ADA);
    const reopened = await database(ADA);
    expect(await readRecentSearches(reopened)).toEqual([]);
  });
});
