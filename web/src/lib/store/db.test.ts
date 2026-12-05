import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { accountDbName, deleteOtherAccountDbs, openAccountDb } from "./db.ts";

const current = "00000000-0000-4000-8000-000000000001";
const orphan = "00000000-0000-4000-8000-000000000002";

describe("deleteOtherAccountDbs", () => {
  it("deletes the databases of other accounts and keeps the current one and unrelated databases", async () => {
    for (const id of [current, orphan]) (await openAccountDb(id)).close();
    const unrelated = indexedDB.open("vesper-probe");
    await new Promise((resolve) => (unrelated.onsuccess = resolve));
    unrelated.result.close();

    await deleteOtherAccountDbs(current);

    const names = (await indexedDB.databases()).map((database) => database.name);
    expect(names).toContain(accountDbName(current));
    expect(names).toContain("vesper-probe");
    expect(names).not.toContain(accountDbName(orphan));
  });
});
