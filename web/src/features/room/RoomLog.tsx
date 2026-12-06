import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useSearchParams } from "react-router";
import { reportBackground, useAccountData } from "../../app/accountData.tsx";
import { removeMessage } from "../../app/logActions.ts";
import { useViewTransition } from "../../app/motion.ts";
import { useReadMarker } from "../../app/reading.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { Message, Room, RoomSummary } from "../../lib/api/schemas.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog } from "../../ui/Dialog.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import {
  addedOwnSend,
  buildLogRows,
  countUnseen,
  dividerIndex,
  estimateRowHeight,
  isNearBottom,
  lastMessageRow,
  markerMessageId,
  type LogRow,
} from "./logModel.ts";
import type { RoomMatches } from "../search/roomSearchModel.ts";
import { MessageItem } from "./MessageItem.tsx";
import { PendingUpload } from "./PendingUpload.tsx";
import { useRoomMessages, type PendingSend } from "./useRoomMessages.ts";

/** Within this distance of the end the log counts as "at the latest message" and follows new ones. */
const END_THRESHOLD_PX = 120;
/** The "load older messages" header above the first row; it lives in the list's start padding. */
const HISTORY_HEIGHT = 52;
/** Older history starts loading when the reader scrolls within this distance of the top. */
const LOAD_OLDER_PX = 600;

type RoomLogProps = {
  readonly room: Room;
  readonly selfId: string;
  readonly nameOf: (accountId: string) => string;
  readonly pending: readonly PendingSend[];
  readonly onRetry: (clientMessageId: string) => void;
  readonly onDiscard: (clientMessageId: string) => void;
  /** Hits for the open room search. Null when search is closed. */
  readonly matches: RoomMatches | null;
};

/** Where the read marker stood when the room opened; the "new messages" line stays there while the room is open. */
function useReadMarkerAtOpen(roomId: string): { readonly lastReadId: string | null; readonly unread: number } {
  const client = useQueryClient();
  const [marker] = useState(() => {
    const listed = client.getQueryData<RoomSummary[]>(queryKeys.rooms)?.find((room) => room.id === roomId);
    return { lastReadId: listed?.lastReadMessageId ?? null, unread: listed?.unreadCount ?? 0 };
  });
  return marker;
}

/**
 * The written log, virtualized: only the rows near the viewport are in the DOM, so a room with
 * thousands of messages scrolls as fast as a short one. Rows are measured as they render. The
 * virtualizer anchors to the end (`anchorTo: "end"`): loading older pages or deleting a message
 * above keeps the reader's row in place, and at the bottom it follows new messages.
 */
export function RoomLog({ room, selfId, nameOf, pending, onRetry, onDiscard, matches }: RoomLogProps) {
  const [params, setParams] = useSearchParams();
  const focusId = focusParam(params);
  const log = useRoomMessages(room.id, focusId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const smooth = useViewTransition();
  const marker = useReadMarkerAtOpen(room.id);
  const [deleting, setDeleting] = useState<Message | null>(null);
  const [atLatest, setAtLatest] = useState(true);
  const [lastSeenKey, setLastSeenKey] = useState<string | null>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = log;
  const { hasPreviousPage, isFetchingPreviousPage, fetchPreviousPage } = log;
  const onLiveTail = useOnLiveTail(room.id, focusId, log.messages);

  const divider = useMemo(() => dividerIndex(log.messages, marker.lastReadId, marker.unread, selfId), [log.messages, marker, selfId]);
  const rows = useMemo(
    () => buildLogRows({ messages: log.messages, pending, divider }),
    [log.messages, pending, divider],
  );
  const newest = lastMessageRow(rows);
  const newestId = newest?.message.id ?? null;

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimateRowHeight(rows[index]),
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 8,
    paddingStart: HISTORY_HEIGHT,
    paddingEnd: 16,
    anchorTo: "end",
    followOnAppend: true,
    scrollEndThreshold: END_THRESHOLD_PX,
  });

  // First paint: open on the focused message, else the "new messages" line, else the latest message.
  const placed = useRef(false);
  const placedFocus = useRef<string | null | undefined>(undefined);
  const scrolledMatch = useRef<string | null>(null);
  const activeId = matches?.activeId ?? null;
  const onMissing = matches?.onMissing;
  useLayoutEffect(() => {
    if (activeId === null) {
      scrolledMatch.current = null;
      return;
    }
    if (log.isPending || scrolledMatch.current === activeId) return;
    const index = rows.findIndex((row) => row.kind === "message" && row.message.id === activeId);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: "center" });
      scrolledMatch.current = activeId;
      return;
    }
    onMissing?.(activeId);
  }, [activeId, log.isPending, onMissing, rows, virtualizer]);
  useLayoutEffect(() => {
    if (log.isPending || rows.length === 0 || placedFocus.current === focusId) return;
    placed.current = true;
    placedFocus.current = focusId;
    placeLog(virtualizer, rows, focusId);
  }, [focusId, log.isPending, rows, virtualizer]);

  // A message this person just sent always comes into view, even when they had scrolled up.
  const previousRows = useRef(rows);
  useLayoutEffect(() => {
    if (addedOwnSend(previousRows.current, rows)) virtualizer.scrollToEnd();
    previousRows.current = rows;
  }, [rows, virtualizer]);

  // While at the bottom, everything up to the newest message counts as seen.
  useEffect(() => {
    if (atLatest) setLastSeenKey(newestId);
  }, [atLatest, newestId]);

  // Older pages load from scroll positions only, never from the rows of a render before the
  // first placement: that render starts at the top and would load a page the reader never asked for,
  // shifting the rows under the pending jump to the "new messages" line.
  const onScroll = useCallback(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const nearEnd = isNearBottom(scroller.scrollHeight, scroller.scrollTop, scroller.clientHeight, END_THRESHOLD_PX);
    setAtLatest(nearEnd);
    if (!placed.current) return;
    if (scroller.scrollTop < LOAD_OLDER_PX && hasNextPage && !isFetchingNextPage) void fetchNextPage();
    if (focusId !== null && nearEnd && hasPreviousPage && !isFetchingPreviousPage) void fetchPreviousPage();
  }, [
    fetchNextPage,
    fetchPreviousPage,
    focusId,
    hasNextPage,
    hasPreviousPage,
    isFetchingNextPage,
    isFetchingPreviousPage,
  ]);

  // The live tail's newest message moves the read marker. An island does not: the marker only moves forward.
  useReadMarker(room.id, markerMessageId({ atLatest: atLatest && !log.isPending, newestId, onLiveTail }));

  // Older pages also load without a scroll event: a log shorter than the viewport cannot scroll,
  // and a wheel at the very top fires none, so a reader still near the top after a page lands
  // would otherwise wait forever for the next one.
  const items = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!placed.current || scroller === null || !hasNextPage || isFetchingNextPage) return;
    if (totalSize > scroller.clientHeight && scroller.scrollTop >= LOAD_OLDER_PX) return;
    void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage, totalSize]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!placed.current || scroller === null || focusId === null || !hasPreviousPage || isFetchingPreviousPage) return;
    if (scroller.scrollHeight > scroller.clientHeight) return;
    void fetchPreviousPage();
  }, [fetchPreviousPage, focusId, hasPreviousPage, isFetchingPreviousPage, totalSize]);

  const unseen = atLatest ? 0 : countUnseen(rows, lastSeenKey, selfId);
  const showJump = !log.isPending && (!atLatest || (focusId !== null && !onLiveTail));
  const jumpToLatest = () => {
    if (focusId !== null && !onLiveTail) {
      setParams(clearAt(params), { replace: true });
      return;
    }
    virtualizer.scrollToEnd({ behavior: smooth ? "smooth" : "auto" });
    scrollRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        tabIndex={0}
        aria-label="Messages, scroll with the arrow keys"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 scroll-quiet focus-visible:outline-offset-[-2px] md:px-5"
      >
        {log.isPending ? (
          <LogSkeleton />
        ) : log.isError ? (
          <div className="flex flex-col items-start gap-3 py-4">
            <ErrorNote>The log could not load. {messageOf(log.error)}</ErrorNote>
            <Button size="sm" icon="refresh" onClick={() => void log.refetch()}>
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          <p className="m-0 py-10 text-center text-sm text-muted">Nothing written yet. The log stays after every call.</p>
        ) : (
          <div className="relative" style={{ height: totalSize }}>
            <div className="absolute inset-x-0 top-0 flex items-center justify-center" style={{ height: HISTORY_HEIGHT }}>
              {hasNextPage ? (
                <Button size="sm" tone="quiet" busy={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                  Load older messages
                </Button>
              ) : (
                <p className="m-0 text-center text-xs text-faint">This is the start of the log.</p>
              )}
            </div>
            <ol role="log" aria-label="Messages" aria-live="off" className="absolute inset-0 m-0 list-none p-0">
            {items.map((item) => {
              const row = rows[item.index];
              if (row === undefined) return null;
              const marked = rowMark(row, focusId, matches);
              return (
                <li
                  key={item.key}
                  data-index={item.index}
                  ref={virtualizer.measureElement}
                  aria-current={marked.current ? "true" : undefined}
                  className={cx(
                    "absolute top-0 left-0 w-full",
                    marked.current && "rounded-[12px] bg-accent/15",
                    !marked.current && marked.hit && "rounded-[12px] bg-accent/10",
                  )}
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <LogRowView
                    row={row}
                    room={room}
                    selfId={selfId}
                    nameOf={nameOf}
                    onDelete={setDeleting}
                    onRetry={onRetry}
                    onDiscard={onDiscard}
                  />
                </li>
              );
            })}
            </ol>
          </div>
        )}
      </div>
      <LiveAnnouncer newest={newest} selfId={selfId} nameOf={nameOf} ready={!log.isPending} />
      {showJump ? (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 flex -translate-x-1/2 animate-rise cursor-pointer items-center gap-1.5 rounded-full bg-pearl px-3.5 py-2 text-xs font-semibold text-on-pearl shadow-[var(--shadow-dock)]"
        >
          <Icon name="arrowDown" size={14} />
          {unseen === 0 ? "Jump to latest" : unseen === 1 ? "1 new message" : `${unseen} new messages`}
        </button>
      ) : null}
      <DeleteDialog message={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

type LogRowViewProps = {
  readonly row: LogRow;
  readonly room: Room;
  readonly selfId: string;
  readonly nameOf: (accountId: string) => string;
  readonly onDelete: (message: Message) => void;
  readonly onRetry: (clientMessageId: string) => void;
  readonly onDiscard: (clientMessageId: string) => void;
};

type RowPaint = { readonly current: boolean; readonly hit: boolean };

function rowMark(row: LogRow, focusId: string | null, matches: RoomMatches | null): RowPaint {
  if (row.kind !== "message") return { current: false, hit: false };
  const id = row.message.id;
  const current = id === focusId || id === matches?.activeId;
  return { current, hit: matches !== null && matches.ids.has(id) };
}

function focusParam(params: URLSearchParams): string | null {
  const raw = params.get("at");
  if (raw === null || raw.length === 0) return null;
  return raw;
}

function clearAt(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete("at");
  return next;
}

/** The normal log is the live tail. A focused window is the tail only when it contains the sync mark. */
function useOnLiveTail(roomId: string, focusId: string | null, messages: readonly Message[]): boolean {
  const data = useAccountData();
  const [syncedThrough, setSyncedThrough] = useState<string | null>(null);
  useEffect(() => {
    if (focusId === null) return;
    let alive = true;
    data.cache.meta(roomId).then((meta) => {
      if (alive) setSyncedThrough(meta?.syncedThrough ?? null);
    }, reportBackground);
    return () => {
      alive = false;
    };
  }, [data, focusId, messages, roomId]);
  if (focusId === null) return true;
  return syncedThrough !== null && messages.some((message) => message.id === syncedThrough);
}

type LogScroller = {
  scrollToIndex: (index: number, options: { align: "center" | "start" }) => void;
  scrollToEnd: () => void;
};

function placeLog(virtualizer: LogScroller, rows: readonly LogRow[], focusId: string | null): void {
  if (focusId !== null) {
    const index = rows.findIndex((row) => row.kind === "message" && row.message.id === focusId);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "center" });
    else virtualizer.scrollToEnd();
    return;
  }
  const dividerRow = rows.findIndex((row) => row.kind === "divider");
  if (dividerRow !== -1) virtualizer.scrollToIndex(dividerRow, { align: "start" });
  else virtualizer.scrollToEnd();
}

function LogRowView({ row, room, selfId, nameOf, onDelete, onRetry, onDiscard }: LogRowViewProps) {
  switch (row.kind) {
    case "divider":
      return (
        <div role="separator" aria-label="New messages" className="flex items-center gap-3 pt-4 pb-1">
          <span aria-hidden="true" className="h-px flex-1 bg-coral/50" />
          <span aria-hidden="true" className="text-[11px] font-semibold tracking-[0.06em] text-coral-soft uppercase">
            New messages
          </span>
          <span aria-hidden="true" className="h-px flex-1 bg-coral/50" />
        </div>
      );
    case "message":
      return (
        <div className={row.grouped ? "pt-1.5" : "pt-4"}>
          <MessageItem message={row.message} room={room} selfId={selfId} grouped={row.grouped} nameOf={nameOf} onDelete={onDelete} />
        </div>
      );
    case "pending":
      return (
        <div className="pt-4">
          <PendingItem item={row.item} onRetry={onRetry} onDiscard={onDiscard} />
        </div>
      );
  }
}

/** Says new messages from others out loud. Rows mount and unmount while scrolling, so the log itself stays silent. */
function LiveAnnouncer({
  newest,
  selfId,
  nameOf,
  ready,
}: {
  readonly newest: Extract<LogRow, { kind: "message" }> | null;
  readonly selfId: string;
  readonly nameOf: (id: string) => string;
  readonly ready: boolean;
}) {
  const [text, setText] = useState("");
  const first = useRef<string | null | undefined>(undefined);
  const id = newest?.message.id ?? null;
  useEffect(() => {
    if (!ready) return;
    // The newest message at open is not news.
    if (first.current === undefined) {
      first.current = id;
      return;
    }
    if (newest === null || id === first.current || newest.message.authorId === selfId || newest.message.kind !== "text") return;
    first.current = id;
    setText(`${nameOf(newest.message.authorId)}: ${newest.message.body.slice(0, 200)}`);
  }, [id, newest, nameOf, ready, selfId]);
  return (
    <p aria-live="polite" className="sr-only">
      {text}
    </p>
  );
}

function LogSkeleton() {
  return (
    <div role="status" aria-label="Loading the log" className="flex flex-col gap-5 py-6">
      {[60, 40, 75, 50].map((width, index) => (
        <div key={index} className={cx("flex items-start gap-2.5", index % 2 === 1 && "flex-row-reverse")}>
          <span className="size-8 shrink-0 animate-pulse rounded-full bg-wash-strong motion-reduce:animate-none" />
          <span className="h-12 animate-pulse rounded-[16px] bg-wash motion-reduce:animate-none" style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}

function PendingPulse(): ReactElement {
  return (
    <span
      aria-hidden="true"
      className="size-1.5 animate-pulse rounded-full bg-accent-soft motion-reduce:animate-none"
    />
  );
}

type FailedActionsProps = {
  readonly item: PendingSend;
  readonly onRetry: (id: string) => void;
  readonly onDiscard: (id: string) => void;
};

function FailedActions({ item, onRetry, onDiscard }: FailedActionsProps): ReactElement {
  const retry = (): void => onRetry(item.clientMessageId);
  const discard = (): void => onDiscard(item.clientMessageId);
  return (
    <>
      <button type="button" className="cursor-pointer font-semibold text-fg underline" onClick={retry}>
        Retry
      </button>
      <button type="button" className="cursor-pointer text-muted underline" onClick={discard}>
        Discard
      </button>
    </>
  );
}

function PendingItem({
  item,
  onRetry,
  onDiscard,
}: {
  readonly item: PendingSend;
  readonly onRetry: (id: string) => void;
  readonly onDiscard: (id: string) => void;
}) {
  const failed = item.status === "failed";
  const status = failed
    ? `Not sent. ${item.error ?? ""}`.trim()
    : item.status === "uploading"
      ? `Uploading ${item.files.length === 1 ? "1 file" : `${item.files.length} files`}…`
      : item.status === "queued"
        ? (item.error ?? "Waiting for the connection…")
        : "Sending…";
  return (
    <div className="flex flex-row-reverse items-start gap-2.5">
      <div className="flex min-w-0 max-w-[min(85%,36rem)] flex-col items-end gap-1">
        <div
          className={cx(
            "rounded-[16px_4px_16px_16px] border border-dashed px-[13px] py-2.5 text-sm leading-normal whitespace-pre-wrap text-fg [overflow-wrap:anywhere]",
            failed ? "border-coral/70 bg-coral/10" : "border-accent/60 bg-accent/12",
          )}
        >
          {item.body}
        </div>
        {item.files.length > 0 ? (
          <PendingUpload item={item} onRetry={onRetry} onDiscard={onDiscard} />
        ) : (
          <div className={failed ? "flex items-center gap-2 text-xs text-coral-soft" : "flex items-center gap-1.5 text-xs text-muted"}>
            {failed ? <Icon name="alert" size={14} /> : <PendingPulse />}
            <span role={failed ? "alert" : "status"}>{status}</span>
            {failed ? <FailedActions item={item} onRetry={onRetry} onDiscard={onDiscard} /> : null}
          </div>
        )}
      </div>
    </div>
  );
}

function DeleteDialog({ message, onClose }: { readonly message: Message | null; readonly onClose: () => void }) {
  const client = useQueryClient();
  const remove = useMutation({
    mutationFn: (target: Message) => api.deleteMessage(target.id),
    onSuccess: (_, target) => {
      removeMessage(client, target.roomId, target.id);
      onClose();
    },
  });
  const hasFiles = (message?.files.length ?? 0) > 0;
  return (
    <Dialog
      open={message !== null}
      title="Delete this message?"
      description={hasFiles ? "Its files are deleted with it. This cannot be undone." : "This cannot be undone."}
      onClose={onClose}
      locked={remove.isPending}
    >
      {remove.isError ? <ErrorNote>{messageOf(remove.error)}</ErrorNote> : null}
      <div className="flex justify-end gap-3">
        <Button tone="quiet" onClick={onClose} disabled={remove.isPending}>
          Keep it
        </Button>
        <Button tone="danger" icon="trash" busy={remove.isPending} onClick={() => message !== null && remove.mutate(message)}>
          Delete message
        </Button>
      </div>
    </Dialog>
  );
}
