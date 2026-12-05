import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { api, queryKeys } from "../lib/api/client.ts";
import type { Account, Bookmark, Contact, Presence } from "../lib/api/schemas.ts";
import { useSelf } from "./session.tsx";
import { useSettings } from "./settings.ts";

/** What the client knows about one account beyond its name: presence, picture, and status text. */
export type PersonCard = {
  readonly presence: Presence | null;
  readonly avatarUrl: string | null;
  readonly statusText: string | null;
};

const UNKNOWN: PersonCard = { presence: null, avatarUrl: null, statusText: null };

/** The presence this account shows itself: its chosen status, with invisible shown as offline. */
export function ownPresence(self: Account): Presence {
  return self.status === "invisible" ? "offline" : self.status;
}

function cardFromContacts(contacts: readonly Contact[], accountId: string): PersonCard | null {
  const contact = contacts.find((row) => row.id === accountId);
  return contact === undefined ? null : { presence: contact.presence, avatarUrl: contact.avatarUrl, statusText: contact.statusText };
}

function cardFromBookmarks(bookmarks: readonly Bookmark[], accountId: string): PersonCard | null {
  const row = bookmarks.find((bookmark) => bookmark.kind === "account" && bookmark.accountId === accountId);
  return row?.kind === "account" ? { presence: row.presence, avatarUrl: row.avatarUrl, statusText: row.statusText } : null;
}

/*
  Avatars mount by the hundred (room list, log, members), so these lookups read the shared
  contacts and bookmarks queries without refetching on every mount. Presence frames patch those
  queries (app/socket.tsx), so every avatar follows them live.
*/
const LOOKUP = { refetchOnMount: false, refetchOnWindowFocus: false } as const;

/**
 * Presence, picture, and status text for an account, from this account's own profile, its
 * contacts, or its favorites. Unknown accounts give nulls (no dot, initials).
 */
export function usePersonCard(accountId: string): PersonCard {
  const self = useSelf();
  const showStatus = useSettings().privacy.showStatus;
  const fromContacts = useCallback((rows: readonly Contact[]) => cardFromContacts(rows, accountId), [accountId]);
  const fromBookmarks = useCallback((rows: readonly Bookmark[]) => cardFromBookmarks(rows, accountId), [accountId]);
  const isSelf = accountId === self.id;
  const contact = useQuery({ queryKey: queryKeys.contacts, queryFn: api.contacts, select: fromContacts, enabled: !isSelf, ...LOOKUP });
  const bookmark = useQuery({ queryKey: queryKeys.bookmarks, queryFn: api.bookmarks, select: fromBookmarks, enabled: !isSelf, ...LOOKUP });
  if (isSelf) {
    return { presence: showStatus ? ownPresence(self) : "offline", avatarUrl: self.avatarUrl, statusText: self.statusText };
  }
  const found = contact.data ?? bookmark.data ?? null;
  if (found === null) return UNKNOWN;
  // A favorite that is also a contact: prefer whichever copy carries the presence.
  if (found.presence === null && bookmark.data?.presence != null) return { ...found, presence: bookmark.data.presence };
  return found;
}
