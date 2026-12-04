import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useCallback } from "react";
import { api, queryKeys } from "../lib/api/client.ts";
import { isUnauthenticated } from "../lib/api/http.ts";
import type { Account } from "../lib/api/schemas.ts";

/**
 * The signed-in account, or null when there is no session.
 * A 401 resolves to null instead of an error so the router can redirect.
 */
export function useAccountQuery() {
  return useQuery({
    queryKey: queryKeys.account,
    queryFn: async ({ signal }): Promise<Account | null> => {
      try {
        return await api.account(signal);
      } catch (error) {
        if (isUnauthenticated(error)) return null;
        throw error;
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

export const AccountContext = createContext<Account | null>(null);

/** The current account inside the signed-in shell. */
export function useSelf(): Account {
  const account = use(AccountContext);
  if (account === null) throw new Error("useSelf is only available inside the signed-in shell");
  return account;
}

export function useSignOut(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    try {
      await api.signOut();
    } finally {
      client.clear();
      client.setQueryData(queryKeys.account, null);
    }
  }, [client]);
}
