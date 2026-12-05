import "fake-indexeddb/auto";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteAccountDb, openAccountDb, type VesperDb } from "./db.ts";
import { hydrateQueries, persistQueries, QUERY_KEY_PREFIX } from "./queryPersist.ts";

const CONTACT = { id: "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f01", handle: "mira_k", displayName: "Mira", avatarUrl: null, presence: null, statusText: null };

let db: VesperDb;

beforeEach(async () => {
  db = await openAccountDb("persist-test");
});

afterEach(async () => {
  db.close();
  await deleteAccountDb("persist-test");
});

describe("query persistence", () => {
  it("stores a successful list answer and paints it in the next session as stale data", async () => {
    const first = new QueryClient();
    const stop = persistQueries(first, db, (error) => {
      throw error;
    });
    await first.fetchQuery({ queryKey: ["contacts"], queryFn: () => [CONTACT] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    stop();

    const next = new QueryClient();
    await hydrateQueries(next, db);

    expect(next.getQueryData(["contacts"])).toEqual([CONTACT]);
    expect(next.getQueryState(["contacts"])?.dataUpdatedAt).toBe(first.getQueryState(["contacts"])?.dataUpdatedAt);
  });

  it("revalidates hydrated data on first use even when it was stored a moment ago", async () => {
    // Another tab may have written an older answer last; a reload inside staleTime must not trust it.
    await db.put("kv", { value: [CONTACT], storedAt: Date.now() }, `${QUERY_KEY_PREFIX}${JSON.stringify(["contacts"])}`);

    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000 } } });
    await hydrateQueries(client, db);

    expect(client.getQueryData(["contacts"])).toEqual([CONTACT]);
    expect(client.getQueryState(["contacts"])?.isInvalidated).toBe(true);
  });

  it("skips stored data that no longer matches its schema", async () => {
    await db.put("kv", { value: [{ id: "not-a-uuid" }], storedAt: 1 }, `${QUERY_KEY_PREFIX}${JSON.stringify(["contacts"])}`);

    const client = new QueryClient();
    await hydrateQueries(client, db);

    expect(client.getQueryData(["contacts"])).toBeUndefined();
  });
});
