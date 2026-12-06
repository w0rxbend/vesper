import { z } from "zod";
import type { VesperDb } from "../../lib/store/db.ts";

/**
 * Recent message searches live in the account's kv store. Sign-out deletes that database
 * (`wipeAccountData`), so these rows leave with the rest of the cache. No database version bump:
 * the kv store is already there, and a bump would drop the outbox.
 */
export const recentSearchesKey = "recent-message-searches";

const RECENT_LIMIT = 8;
const MAX_STORED = 200;

const recentSchema = z.array(z.unknown()).transform((rows) => rows.flatMap(storedSearch).slice(0, RECENT_LIMIT));

function storedSearch(row: unknown): readonly string[] {
  if (typeof row !== "string") return [];
  const trimmed = row.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_STORED) return [];
  return [trimmed];
}

export async function readRecentSearches(db: VesperDb): Promise<readonly string[]> {
  const stored = await db.get("kv", recentSearchesKey);
  if (stored === undefined) return [];
  const parsed = recentSchema.safeParse(stored.value);
  return parsed.success ? parsed.data : [];
}

export async function rememberSearch(db: VesperDb, query: string): Promise<readonly string[]> {
  const trimmed = query.trim();
  const prior = await readRecentSearches(db);
  if (trimmed.length === 0 || trimmed.length > MAX_STORED) return prior;
  const next = [trimmed, ...prior.filter((entry) => entry !== trimmed)].slice(0, RECENT_LIMIT);
  await db.put("kv", { value: next, storedAt: Date.now() }, recentSearchesKey);
  return next;
}
