import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, isUnauthenticated, NETWORK_ERROR } from "../lib/api/http.ts";
import { queryKeys } from "../lib/api/client.ts";
import type { Account } from "../lib/api/schemas.ts";

/**
 * Any 401 from any request means the session is gone. Dropping the cached account sends the
 * shell back to sign-in without each screen handling it, and the account's local data is deleted.
 */
function onAnyError(client: () => QueryClient, error: unknown): void {
  if (!isUnauthenticated(error)) return;
  const accountId = client().getQueryData<Account | null>(queryKeys.account)?.id ?? null;
  client().setQueryData(queryKeys.account, null);
  // Loaded on demand: the sign-in page does not carry the local-data code.
  void import("./accountData.tsx").then((data) => data.wipeAccountData(client(), accountId).catch(data.reportBackground));
}

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error) => onAnyError(() => client, error) }),
    mutationCache: new MutationCache({ onError: (error) => onAnyError(() => client, error) }),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: true,
        retry: (failures, error) => retryable(error) && failures < 2,
      },
      mutations: { retry: false },
    },
  });
  return client;
}

/** Only network failures and 5xx answers are worth a retry; 4xx answers will not change. */
function retryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.code === NETWORK_ERROR || error.status >= 500;
}
