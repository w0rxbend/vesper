// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Account } from "../lib/api/schemas.ts";
import { accountDbName, openAccountDb } from "../lib/store/db.ts";
import { ACCOUNT_KV_KEY, lastAccountId, rememberLastAccount } from "../lib/store/lastAccount.ts";
import { useAccountQuery, useForgetLastSession } from "./session.tsx";

const stale: Account = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "a@example.com",
  handle: "anna_a",
  displayName: "Anna",
  avatarUrl: null,
  status: "online",
  statusText: null,
  accent: null,
};

/** The account check as the sign-in route runs it. */
function useSignInRoute() {
  const account = useAccountQuery();
  useForgetLastSession(account.data === null);
  return account;
}

function renderSignInRoute() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { readonly children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(useSignInRoute, { wrapper });
}

async function databaseNames(): Promise<readonly (string | undefined)[]> {
  return (await indexedDB.databases()).map((database) => database.name);
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("session check", () => {
  it("deletes the last account's database and offline copy when the startup check answers 401", async () => {
    const db = await openAccountDb(stale.id);
    await db.put("kv", { value: stale, storedAt: 1 }, ACCOUNT_KV_KEY);
    db.close();
    rememberLastAccount(stale.id);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "unauthenticated", message: "Sign in." }, { status: 401 })));

    const signedOut = renderSignInRoute();
    await waitFor(() => expect(lastAccountId()).toBeNull());
    await waitFor(async () => expect(await databaseNames()).not.toContain(accountDbName(stale.id)));
    expect(signedOut.result.current.data).toBeNull();

    // A later offline start finds nothing to open, so the shell stays closed.
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const offline = renderSignInRoute();
    await waitFor(() => expect(offline.result.current.isError).toBe(true));
    expect(offline.result.current.data).toBeUndefined();
  });
});
