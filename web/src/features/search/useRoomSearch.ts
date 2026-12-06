import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useSearchParams } from "react-router";
import { reportBackground, useAccountData } from "../../app/accountData.tsx";
import { api, queryKeys } from "../../lib/api/client.ts";
import type { Message, MessageSearchHit, MessageSearchPage, Room } from "../../lib/api/schemas.ts";
import {
  authorIdsNamed,
  isScanResponse,
  scanMessages,
  type LocalMessage,
  type ScanHit,
  type ScanRequest,
} from "../../lib/search/localSearch.ts";
import {
  messageSearchOf,
  parseSearchQuery,
  type MessageSearch,
  type ParsedSearch,
} from "../../lib/search/parseQuery.ts";
import type { MessageCache } from "../../lib/store/messageCache.ts";
import {
  advanceMatch,
  matchAnnouncement,
  placedIndex,
  preferServerHits,
  searchNotice,
  type RoomMatches,
  type SearchNoticeInput,
} from "./roomSearchModel.ts";

const SERVER_WAIT_MS = 300;

export type RoomSearch = {
  readonly open: boolean;
  readonly query: string;
  readonly announcement: string;
  readonly snippet: string;
  readonly notice: string | null;
  readonly focusToken: number;
  readonly matches: RoomMatches | null;
  readonly openSearch: () => void;
  readonly setQuery: (query: string) => void;
  readonly step: (direction: "next" | "previous") => void;
  readonly close: () => void;
};

type Session = {
  readonly open: boolean;
  readonly query: string;
  readonly focusToken: number;
  readonly placedId: string | null;
  readonly askedRef: { current: string | null };
  readonly setQuery: (query: string) => void;
  readonly setPlacedId: (id: string | null) => void;
  readonly openSearch: () => void;
  readonly close: () => void;
};

type Sources = {
  readonly parsed: ParsedSearch;
  readonly authorIds: readonly string[] | null;
  readonly localHits: readonly ScanHit[];
  readonly page: MessageSearchPage | null;
  readonly offline: boolean;
};

export function useRoomSearch(room: Room): RoomSearch {
  const [, setParams] = useSearchParams();
  const session = useSearchSession();
  const sources = useSearchSources(room, session.open, session.query);
  const view = searchView(sources, session.query, session.placedId);
  useAskedGuard(view.activeId, session.askedRef);
  useFindKeys(session.open, session.openSearch, session.close);
  const onMissing = useMissing(setParams, session.askedRef);
  const step = useStep(view.hits, session.placedId, session.setPlacedId);
  const matches = useMatchSet(session.open, view.hits, view.activeId, onMissing);
  return publishSearch({ session, view, matches, step });
}

function useSearchSession(): Session {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focusToken, setFocusToken] = useState(0);
  const [placedId, setPlacedId] = useState<string | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const askedRef = useRef<string | null>(null);
  const openSearch = useOpener(open, restoreRef, setOpen, setFocusToken);
  const close = useCallback(() => {
    setOpen(false);
    setPlacedId(null);
    restoreFocus(restoreRef);
  }, []);
  return { open, query, focusToken, placedId, askedRef, setQuery, setPlacedId, openSearch, close };
}

type Authors = {
  readonly now: readonly string[] | null;
  readonly settled: readonly string[] | null;
  readonly settledParsed: ParsedSearch;
};

function useSearchSources(room: Room, open: boolean, query: string): Sources {
  const account = useAccountData();
  const parsed = useMemo(() => parseSearchQuery(query), [query]);
  const debounced = useDebounced(query);
  const authors = useAuthors(room, parsed, debounced);
  const stored = useStoredMessages(account.cache, room.id, open, debounced);
  const hits = useWorkerScan(useLocalJob(open, parsed, authors.now, stored));
  const server = useServerSearch(room.id, open, useServerQuery(room.id, authors));
  return { parsed, authorIds: authors.now, localHits: hits, page: server.page, offline: server.offline };
}

function useAuthors(room: Room, parsed: ParsedSearch, debounced: string): Authors {
  const settledParsed = useMemo(() => parseSearchQuery(debounced), [debounced]);
  const now = useMemo(() => authorIdsNamed(room.members, parsed.from), [parsed.from, room.members]);
  const settled = useMemo(
    () => authorIdsNamed(room.members, settledParsed.from),
    [room.members, settledParsed.from],
  );
  return { now, settled, settledParsed };
}

function useLocalJob(
  open: boolean,
  parsed: ParsedSearch,
  authorIds: readonly string[] | null,
  stored: readonly LocalMessage[] | null,
): ScanRequest | null {
  return useMemo(
    () => (open ? localRequest(parsed, authorIds, stored) : null),
    [authorIds, open, parsed, stored],
  );
}

function useServerQuery(roomId: string, authors: Authors): MessageSearch | null {
  return useMemo(
    () => serverRequest(roomId, authors.settledParsed, authors.settled),
    [authors, roomId],
  );
}

type SearchView = {
  readonly hits: readonly ScanHit[];
  readonly announcement: string;
  readonly snippet: string;
  readonly notice: string | null;
  readonly activeId: string | null;
};

function searchView(sources: Sources, query: string, placedId: string | null): SearchView {
  const serverHits = sources.page === null ? null : sources.page.hits.map(toScanHit);
  const hits = preferServerHits(sources.localHits, serverHits);
  const index = placedIndex(hits, placedId);
  const activeId = index === null ? null : placedId;
  const searching = sources.parsed.terms.length > 0 && !sources.parsed.dateError;
  return {
    hits,
    activeId,
    announcement: searching ? matchAnnouncement(hits.length, index, sources.page?.hasMore === true) : "",
    snippet: snippetOf(hits, activeId),
    notice: searchNotice(noticeInput(sources, query)),
  };
}

function noticeInput(sources: Sources, query: string): SearchNoticeInput {
  const unknownFrom = sources.authorIds !== null && sources.authorIds.length === 0 ? sources.parsed.from : null;
  const idle = sources.parsed.terms.length === 0 && !sources.parsed.dateError && unknownFrom === null;
  const needsWord = query.trim().length > 0 && idle;
  return { dateError: sources.parsed.dateError, unknownFrom, offline: sources.offline, needsWord };
}

function snippetOf(hits: readonly ScanHit[], activeId: string | null): string {
  const hit = activeId === null ? hits[0] : hits.find((item) => item.id === activeId);
  return hit?.snippet ?? "";
}

function roomMatches(
  open: boolean,
  hits: readonly ScanHit[],
  activeId: string | null,
  onMissing: (messageId: string) => void,
): RoomMatches | null {
  if (!open || hits.length === 0) return null;
  return { ids: new Set(hits.map((hit) => hit.id)), activeId, onMissing };
}

function localRequest(
  parsed: ParsedSearch,
  authorIds: readonly string[] | null,
  stored: readonly LocalMessage[] | null,
): ScanRequest | null {
  if (stored === null || parsed.dateError || parsed.terms.length === 0) return null;
  if (authorIds !== null && authorIds.length === 0) return null;
  return {
    requestId: 0,
    messages: stored,
    terms: parsed.terms,
    authorIds,
    hasFile: parsed.hasFile,
    before: parsed.before,
    after: parsed.after,
  };
}

function serverRequest(
  roomId: string,
  parsed: ParsedSearch,
  authorIds: readonly string[] | null,
): MessageSearch | null {
  const authorId = authorIds !== null && authorIds.length === 1 ? (authorIds[0] ?? null) : null;
  return messageSearchOf(roomId, parsed, authorId);
}

type ServerPage = { readonly page: MessageSearchPage | null; readonly offline: boolean };

function useServerSearch(roomId: string, open: boolean, request: MessageSearch | null): ServerPage {
  const server = useQuery({
    queryKey: queryKeys.messageSearch(roomId, request),
    queryFn: ({ signal }) => fetchSearch(request, signal),
    enabled: open && request !== null,
    staleTime: 15_000,
    retry: false,
  });
  const offline = request !== null && server.isError;
  const pending = !open || request === null || !server.isSuccess || server.isFetching;
  if (pending) return { page: null, offline };
  return { page: server.data, offline: false };
}

async function fetchSearch(request: MessageSearch | null, signal: AbortSignal): Promise<MessageSearchPage> {
  if (request === null) throw new Error("Search ran without a query");
  return api.searchMessages(request, signal);
}

function toScanHit(hit: MessageSearchHit): ScanHit {
  return { id: hit.id, snippet: hit.snippet.length > 0 ? hit.snippet : fileSnippet(hit), createdAt: hit.createdAt };
}

function fileSnippet(hit: MessageSearchHit): string {
  return hit.files.find((file) => file.snippet.length > 0)?.snippet ?? "";
}

function toLocalMessage(message: Message): LocalMessage {
  return {
    id: message.id,
    authorId: message.authorId,
    body: message.body,
    createdAt: message.createdAt,
    fileNames: message.files.map((file) => file.originalName),
  };
}

function useDebounced(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SERVER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function useStoredMessages(
  cache: MessageCache,
  roomId: string,
  open: boolean,
  refreshKey: string,
): readonly LocalMessage[] | null {
  const [stored, setStored] = useState<readonly LocalMessage[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    cache.storedInRoom(roomId).then((messages) => {
      if (alive) setStored(messages.map(toLocalMessage));
    }, reportBackground);
    return () => {
      alive = false;
    };
  }, [cache, open, refreshKey, roomId]);
  return open ? stored : null;
}

function useWorkerScan(job: ScanRequest | null): readonly ScanHit[] {
  const workerRef = useWorker();
  const requestIds = useRef(0);
  const [hits, setHits] = useState<readonly ScanHit[]>([]);
  useEffect(() => scanPosted(job, workerRef.current, requestIds, setHits), [job, workerRef]);
  return hits;
}

function useWorker(): RefObject<Worker | null> {
  const workerRef = useRef<Worker | null>(null);
  useEffect(() => {
    const worker = new Worker(workerUrl(), { type: "module" });
    workerRef.current = worker;
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);
  return workerRef;
}

function workerUrl(): URL {
  return new URL("../../lib/search/localSearch.worker.ts", import.meta.url);
}

function scanPosted(
  job: ScanRequest | null,
  worker: Worker | null,
  requestIds: { current: number },
  setHits: (hits: readonly ScanHit[]) => void,
): (() => void) | undefined {
  if (job === null) {
    setHits([]);
    return undefined;
  }
  requestIds.current += 1;
  const posted = { ...job, requestId: requestIds.current };
  if (worker === null) {
    setHits(scanMessages(posted));
    return undefined;
  }
  return bindWorker(worker, posted, setHits);
}

function bindWorker(worker: Worker, job: ScanRequest, setHits: (hits: readonly ScanHit[]) => void): () => void {
  const onMessage = (event: MessageEvent) => {
    if (!isScanResponse(event.data) || event.data.requestId !== job.requestId) return;
    setHits(event.data.hits);
  };
  const onError = (event: ErrorEvent) => {
    reportBackground(event.error instanceof Error ? event.error : new Error(event.message));
    setHits(scanMessages(job));
  };
  worker.addEventListener("message", onMessage);
  worker.addEventListener("error", onError);
  postJob(worker, job, setHits);
  return () => {
    worker.removeEventListener("message", onMessage);
    worker.removeEventListener("error", onError);
  };
}

function postJob(worker: Worker, job: ScanRequest, setHits: (hits: readonly ScanHit[]) => void): void {
  try {
    worker.postMessage(job);
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    reportBackground(error);
    setHits(scanMessages(job));
  }
}

type SetParams = ReturnType<typeof useSearchParams>[1];

function useMissing(setParams: SetParams, askedRef: { current: string | null }): (messageId: string) => void {
  return useCallback(
    (messageId: string) => {
      if (askedRef.current === messageId) return;
      askedRef.current = messageId;
      setParams((current) => withAt(current, messageId), { replace: true });
    },
    [askedRef, setParams],
  );
}

function withAt(current: URLSearchParams, messageId: string): URLSearchParams {
  const next = new URLSearchParams(current);
  next.set("at", messageId);
  return next;
}

function useOpener(
  open: boolean,
  restoreRef: { current: HTMLElement | null },
  setOpen: (open: boolean) => void,
  setFocusToken: (update: (token: number) => number) => void,
): () => void {
  return useCallback(() => {
    if (!open) restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
    setFocusToken((token) => token + 1);
  }, [open, restoreRef, setFocusToken, setOpen]);
}

function restoreFocus(restoreRef: { current: HTMLElement | null }): void {
  const back = restoreRef.current;
  restoreRef.current = null;
  if (back !== null && back.isConnected) back.focus();
}

function useFindKeys(open: boolean, openSearch: () => void, close: () => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => onFindKey(event, open, openSearch, close);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, open, openSearch]);
}

function onFindKey(event: KeyboardEvent, open: boolean, openSearch: () => void, close: () => void): void {
  if (isFindKey(event)) {
    if (dialogOpen()) return;
    event.preventDefault();
    openSearch();
    return;
  }
  if (!open || event.key !== "Escape" || dialogOpen()) return;
  event.preventDefault();
  close();
}

function useAskedGuard(activeId: string | null, askedRef: { current: string | null }): void {
  const seen = useRef<string | null>(null);
  if (seen.current === activeId) return;
  seen.current = activeId;
  askedRef.current = null;
}

function useMatchSet(
  open: boolean,
  hits: readonly ScanHit[],
  activeId: string | null,
  onMissing: (messageId: string) => void,
): RoomMatches | null {
  return useMemo(() => roomMatches(open, hits, activeId, onMissing), [activeId, hits, onMissing, open]);
}

type Published = {
  readonly session: Session;
  readonly view: SearchView;
  readonly matches: RoomMatches | null;
  readonly step: (direction: "next" | "previous") => void;
};

function publishSearch(published: Published): RoomSearch {
  const { session, view, matches, step } = published;
  return {
    open: session.open,
    query: session.query,
    announcement: view.announcement,
    snippet: view.snippet,
    notice: view.notice,
    focusToken: session.focusToken,
    matches,
    openSearch: session.openSearch,
    setQuery: session.setQuery,
    step,
    close: session.close,
  };
}

function isFindKey(event: KeyboardEvent): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f";
}

function dialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

function useStep(
  hits: readonly ScanHit[],
  placedId: string | null,
  setPlacedId: (id: string | null) => void,
): (direction: "next" | "previous") => void {
  return useCallback(
    (direction: "next" | "previous") => {
      const next = advanceMatch(placedIndex(hits, placedId), hits.length, direction);
      setPlacedId(next === null ? null : (hits[next]?.id ?? null));
    },
    [hits, placedId, setPlacedId],
  );
}
