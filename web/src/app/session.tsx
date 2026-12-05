import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, use, useCallback, useEffect } from "react";
import { api, queryKeys } from "../lib/api/client.ts";
import { ApiError, isUnauthenticated, NETWORK_ERROR } from "../lib/api/http.ts";
import type { Account } from "../lib/api/schemas.ts";

/**
 * The signed-in account as the server reports it, or null when there is no session.
 * A 401 resolves to null instead of an error so the router can redirect (the sign-in page then
 * deletes the last account's local data, see useForgetLastSession). When the server cannot be
 * reached, the account cached by the last session opens the app offline (lib/store/lastAccount.ts).
 */
export function useAccountQuery() {
  return useQuery({
    queryKey: queryKeys.account,
    queryFn: async ({ signal }): Promise<Account | null> => {
      try {
        return await api.account(signal);
      } catch (error) {
        if (isUnauthenticated(error)) return null;
        if (error instanceof ApiError && error.code === NETWORK_ERROR) {
          const { cachedAccount } = await import("../lib/store/lastAccount.ts");
          const offline = await cachedAccount();
          if (offline !== null) return offline;
        }
        throw error;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

/**
 * The account cached by the last session in this browser, or null when there is none. A warm start
 * opens the shell with it while useAccountQuery is still asking the server.
 */
export function useCachedAccountQuery() {
  return useQuery({
    queryKey: queryKeys.cachedAccount,
    queryFn: async (): Promise<Account | null> => {
      const { cachedAccount } = await import("../lib/store/lastAccount.ts");
      return cachedAccount();
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/**
 * On the sign-in page with no session, deletes the cache, outbox, and offline copy of the account
 * signed in last in this browser, so they do not outlive the session. The 401 hook in
 * queryClient.ts misses a 401 from the startup check, which resolves to null instead of failing.
 * This runs here rather than when that 401 arrives: a warm start may still be opening the shell
 * from the cached account then, and that open would create the database again. Once the sign-in
 * page shows, the shell is gone and no new one opens without a session.
 */
export function useForgetLastSession(signedOut: boolean): void {
  const client = useQueryClient();
  useEffect(() => {
    if (!signedOut) return;
    forgetLastSession(client).catch((error: unknown) => console.error("Vesper could not delete the last session's local data", error));
  }, [client, signedOut]);
}

async function forgetLastSession(client: QueryClient): Promise<void> {
  const { lastAccountId } = await import("../lib/store/lastAccount.ts");
  const accountId = lastAccountId();
  if (accountId === null) return;
  const { wipeAccountData } = await import("./accountData.tsx");
  await wipeAccountData(client, accountId);
}

export const AccountContext = createContext<Account | null>(null);

/** The current account inside the signed-in shell. */
export function useSelf(): Account {
  const account = use(AccountContext);
  if (account === null) throw new Error("useSelf is only available inside the signed-in shell");
  return account;
}

/** Ends the session and deletes this account's local data (cache, outbox, settings copy) in this browser. */
export function useSignOut(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    const accountId = client.getQueryData<Account | null>(queryKeys.account)?.id ?? null;
    try {
      await api.signOut();
    } finally {
      const { wipeAccountData } = await import("./accountData.tsx");
      const wiped = wipeAccountData(client, accountId);
      // Keep the account query itself: the router observes it, and a removed query notifies no one.
      client.setQueryData(queryKeys.account, null);
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.account[0] });
      await wiped;
    }
  }, [client]);
}
