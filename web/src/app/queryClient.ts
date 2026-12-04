import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { ApiError, isUnauthenticated, NETWORK_ERROR } from "../lib/api/http.ts";
import { queryKeys } from "../lib/api/client.ts";

/**
 * Any 401 from any request means the session is gone. Dropping the cached account sends the
 * shell back to sign-in without each screen handling it.
 */
function onAnyError(client: () => QueryClient, error: unknown): void {
  if (isUnauthenticated(error)) client().setQueryData(queryKeys.account, null);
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
