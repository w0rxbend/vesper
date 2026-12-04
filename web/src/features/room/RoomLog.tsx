import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { removeMessage } from "../../app/socket.tsx";
import { api } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { Message, Room } from "../../lib/api/schemas.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { MessageItem } from "./MessageItem.tsx";
import { useRoomMessages, type PendingSend } from "./useRoomMessages.ts";

const NEAR_BOTTOM_PX = 120;

type RoomLogProps = {
  readonly room: Room;
  readonly selfId: string;
  readonly nameOf: (accountId: string) => string;
  readonly pending: readonly PendingSend[];
  readonly onRetry: (clientMessageId: string) => void;
  readonly onDiscard: (clientMessageId: string) => void;
};

/** The written log: newest at the bottom, older pages on scroll up, and sticky to the bottom while reading live. */
export function RoomLog({ room, selfId, nameOf, pending, onRetry, onDiscard }: RoomLogProps) {
  const log = useRoomMessages(room.id);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const [unseen, setUnseen] = useState(0);
  const [deleting, setDeleting] = useState<Message | null>(null);
  const visible = useMemo(() => {
    const pendingIds = new Set(pending.map((item) => item.clientMessageId));
    return log.messages.filter((message) => !pendingIds.has(message.clientMessageId));
  }, [log.messages, pending]);
  const firstId = visible[0]?.id ?? null;
  const last = visible[visible.length - 1];
  const lastId = last?.id ?? null;
  const lastIsMine = last?.authorId === selfId;
  const pendingCount = pending.length;
  const previous = useRef({ firstId: null as string | null, lastId: null as string | null, pendingCount: 0, height: 0 });

  // Keep the reading position: stay pinned to the bottom for new lines, hold steady when older lines
  // load above. It runs only when the ends of the log or the number of pending sends change, so
  // other re-renders never pull a reader who scrolled up back to the bottom.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const before = previous.current;
    const prepended = before.firstId !== null && firstId !== before.firstId && lastId === before.lastId;
    const newLast = lastId !== before.lastId;
    const newPending = pendingCount > before.pendingCount;
    if (prepended) {
      scroller.scrollTop += scroller.scrollHeight - before.height;
    } else if (newLast || newPending) {
      if (nearBottom.current || newPending || (newLast && lastIsMine) || before.lastId === null) scroller.scrollTop = scroller.scrollHeight;
      else if (newLast) setUnseen((count) => count + 1);
    }
    previous.current = { firstId, lastId, pendingCount, height: scroller.scrollHeight };
  }, [firstId, lastId, lastIsMine, pendingCount]);

  const onScroll = useCallback(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    nearBottom.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM_PX;
    // Older pages load after a scroll to the top; their offset is measured from this height.
    previous.current.height = scroller.scrollHeight;
    if (nearBottom.current) setUnseen(0);
  }, []);

  // Load older pages when the top of the log scrolls into view.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = log;
  useEffect(() => {
    const target = topRef.current;
    if (target === null || !hasNextPage) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    }, { root: scrollRef.current, rootMargin: "200px 0px 0px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const jumpToLatest = () => {
    const scroller = scrollRef.current;
    if (scroller !== null) scroller.scrollTo({ top: scroller.scrollHeight, behavior: "smooth" });
    setUnseen(0);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-4 pt-1.5 pb-4 scroll-quiet md:px-5">
        <div ref={topRef} />
        {log.isPending ? (
          <p role="status" className="m-0 py-6 text-center text-sm text-muted">Loading the log…</p>
        ) : log.isError ? (
          <div className="flex flex-col items-start gap-3 py-4">
            <ErrorNote>The log could not load. {messageOf(log.error)}</ErrorNote>
            <Button size="sm" icon="refresh" onClick={() => void log.refetch()}>
              Try again
            </Button>
          </div>
        ) : (
          <>
            {hasNextPage ? (
              <div className="flex justify-center pb-3">
                <Button size="sm" tone="quiet" busy={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                  Load older messages
                </Button>
              </div>
            ) : visible.length > 0 ? (
              <p className="m-0 pb-4 text-center text-xs text-faint">This is the start of the log.</p>
            ) : null}
            {visible.length === 0 && pending.length === 0 ? (
              <p className="m-0 py-10 text-center text-sm text-muted">Nothing written yet. The log stays after every call.</p>
            ) : null}
            <ol role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions" className="m-0 flex list-none flex-col gap-4 p-0">
              {visible.map((message, index) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  room={room}
                  selfId={selfId}
                  grouped={groupedWithPrevious(visible[index - 1], message)}
                  nameOf={nameOf}
                  onDelete={setDeleting}
                />
              ))}
              {pending.map((item) => (
                <PendingItem key={item.clientMessageId} item={item} onRetry={onRetry} onDiscard={onDiscard} />
              ))}
            </ol>
          </>
        )}
      </div>
      {unseen > 0 ? (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 flex -translate-x-1/2 animate-rise cursor-pointer items-center gap-1.5 rounded-full bg-pearl px-3.5 py-2 text-xs font-semibold text-on-pearl shadow-[var(--shadow-dock)]"
        >
          <Icon name="arrowDown" size={14} />
          {unseen === 1 ? "1 new message" : `${unseen} new messages`}
        </button>
      ) : null}
      <DeleteDialog message={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

function groupedWithPrevious(previous: Message | undefined, message: Message): boolean {
  if (previous === undefined || previous.kind !== "text" || message.kind !== "text") return false;
  if (previous.authorId !== message.authorId) return false;
  if (previous.createdAt === null || message.createdAt === null) return true;
  return message.createdAt - previous.createdAt < 5 * 60_000;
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
  const status =
    item.status === "failed" ? `Not sent. ${item.error ?? ""}` : item.status === "uploading" ? `Uploading ${item.files.length === 1 ? "1 file" : `${item.files.length} files`}…` : "Sending…";
  return (
    <li className="flex flex-row-reverse items-start gap-2.5">
      <div className="flex min-w-0 max-w-[min(85%,36rem)] flex-col items-end gap-1">
        <div className="rounded-[16px_4px_16px_16px] bg-accent-strong/60 px-[13px] py-2.5 text-sm leading-normal whitespace-pre-wrap text-white [overflow-wrap:anywhere]">
          {item.body}
        </div>
        <div className={item.status === "failed" ? "flex items-center gap-2 text-xs text-coral-soft" : "text-xs text-muted"}>
          <span role={item.status === "failed" ? "alert" : "status"}>{status}</span>
          {item.status === "failed" ? (
            <>
              <button type="button" className="cursor-pointer font-semibold text-fg underline" onClick={() => onRetry(item.clientMessageId)}>
                Retry
              </button>
              <button type="button" className="cursor-pointer text-muted underline" onClick={() => onDiscard(item.clientMessageId)}>
                Discard
              </button>
            </>
          ) : null}
        </div>
      </div>
    </li>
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
