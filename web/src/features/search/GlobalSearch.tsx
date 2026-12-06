import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { reportBackground, useAccountData } from "../../app/accountData.tsx";
import type { VesperDb } from "../../lib/store/db.ts";
import { useViewTransition } from "../../app/motion.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { MessageSearchHit, MessageSearchPage } from "../../lib/api/schemas.ts";
import type { MessageSearch } from "../../lib/search/parseQuery.ts";
import { useMediaQuery } from "../../ui/useMediaQuery.ts";
import { useBookmarks, useContacts } from "../people/people.tsx";
import { useRoomOrder } from "../rooms/rooms.ts";
import { messageHref, peopleChoices, roomChoices, SEARCH_SHEET_QUERY } from "./globalSearchModel.ts";
import { readRecentSearches, rememberSearch } from "./recentSearches.ts";
import { SearchDialog, SearchPanel } from "./SearchPanel.tsx";

type Page = {
  readonly hits: readonly MessageSearchHit[];
  readonly searching: boolean;
  readonly notice: string | null;
  readonly truncated: boolean;
};

export default function GlobalSearch({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  const layout = useMediaQuery(SEARCH_SHEET_QUERY) ? "sheet" : "dialog";
  const navigate = useNavigate();
  const transition = useViewTransition();
  const rooms = useRoomOrder();
  const contacts = useContacts();
  const bookmarks = useBookmarks();
  const { db } = useAccountData();
  const [request, setRequest] = useState<MessageSearch | null>(null);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const page = useMessagePage(open, request);
  useRecentSearches(db, setRecent);

  const remember = (query: string) => {
    rememberSearch(db, query).then(setRecent, reportBackground);
  };
  const openHit = (hit: MessageSearchHit) => {
    onClose();
    void navigate(messageHref(hit), { viewTransition: transition });
  };

  return (
    <SearchDialog open={open} layout={layout} onClose={onClose}>
      <SearchPanel
        hits={page.hits}
        rooms={roomChoices(rooms)}
        people={peopleChoices(contacts.data ?? [], bookmarks.data ?? [])}
        recent={recent}
        searching={page.searching}
        serverNotice={page.notice}
        truncated={page.truncated}
        layout={layout}
        onSearch={setRequest}
        onRemember={remember}
        onOpen={openHit}
        onClose={onClose}
      />
    </SearchDialog>
  );
}

function useRecentSearches(db: VesperDb, setRecent: (rows: readonly string[]) => void): void {
  useEffect(() => {
    let alive = true;
    readRecentSearches(db).then(
      (rows) => {
        if (alive) setRecent(rows);
      },
      reportBackground,
    );
    return () => {
      alive = false;
    };
  }, [db, setRecent]);
}

function useMessagePage(open: boolean, request: MessageSearch | null): Page {
  const server = useQuery({
    queryKey: queryKeys.messageSearchAll(request),
    queryFn: ({ signal }) => fetchSearch(request, signal),
    enabled: open && request !== null,
    staleTime: 15_000,
    retry: false,
  });
  if (!open || request === null) return idlePage();
  if (server.isPending || server.isFetching) return { hits: [], searching: true, notice: null, truncated: false };
  if (server.isError) return { hits: [], searching: false, notice: messageOf(server.error), truncated: false };
  return readyPage(server.data);
}

function idlePage(): Page {
  return { hits: [], searching: false, notice: null, truncated: false };
}

function readyPage(page: MessageSearchPage): Page {
  return { hits: page.hits, searching: false, notice: null, truncated: page.hasMore };
}

async function fetchSearch(request: MessageSearch | null, signal: AbortSignal): Promise<MessageSearchPage> {
  if (request === null) throw new Error("Search ran without a query");
  return api.searchMessages(request, signal);
}
