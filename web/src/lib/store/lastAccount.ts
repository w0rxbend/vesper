import { accountSchema, type Account } from "../api/schemas.ts";
import { openAccountDb } from "./db.ts";

/*
  Offline start. The id of the account signed in last in this browser is kept in localStorage (an
  opaque id, no personal data) and the account itself in that account's IndexedDB. When the
  server cannot be reached at startup, the app opens with that account and its cached data; the
  first answer from the server settles the session (a 401 signs out and deletes the data).
*/

const LAST_ACCOUNT_KEY = "vesper.lastAccount";
export const ACCOUNT_KV_KEY = "account";

export function rememberLastAccount(accountId: string): void {
  localStorage.setItem(LAST_ACCOUNT_KEY, accountId);
}

export function forgetLastAccount(): void {
  localStorage.removeItem(LAST_ACCOUNT_KEY);
}

/** The id of the account signed in last in this browser, or null when there is none. */
export function lastAccountId(): string | null {
  return localStorage.getItem(LAST_ACCOUNT_KEY);
}

/** The account cached by the last session, or null when there is none. */
export async function cachedAccount(): Promise<Account | null> {
  const accountId = lastAccountId();
  if (accountId === null) return null;
  const db = await openAccountDb(accountId);
  try {
    const parsed = accountSchema.safeParse((await db.get("kv", ACCOUNT_KV_KEY))?.value);
    return parsed.success && parsed.data.id === accountId ? parsed.data : null;
  } finally {
    db.close();
  }
}
