import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { memo } from "react";
import { api, queryKeys, type MessagePage } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { DeletionMark, Message, MessageFile, Room } from "../../lib/api/schemas.ts";
import { fileBadge, fileHref, isPreviewable } from "../../lib/files.ts";
import { formatBytes, formatClock } from "../../lib/format.ts";
import { Markdown } from "../../lib/markdown/Markdown.tsx";
import { Avatar } from "../../ui/Avatar.tsx";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Menu, type MenuItem } from "../../ui/Menu.tsx";
import { removeMessage } from "../../app/socket.tsx";
import { attachmentCaption } from "./useRoomMessages.ts";

type MessageItemProps = {
  readonly message: Message;
  readonly room: Room;
  readonly selfId: string;
  /** Same author as the message above: no avatar or name line. */
  readonly grouped: boolean;
  readonly nameOf: (accountId: string) => string;
  readonly onDelete: (message: Message) => void;
};

export const MessageItem = memo(function MessageItem({ message, room, selfId, grouped, nameOf, onDelete }: MessageItemProps) {
  if (message.kind !== "text") return <CallLine message={message} nameOf={nameOf} selfId={selfId} />;
  const own = message.authorId === selfId;
  const author = own ? "You" : nameOf(message.authorId);
  const time = message.createdAt === null ? null : formatClock(message.createdAt);
  const showBody = message.body.length > 0 && !(message.files.length > 0 && message.body === attachmentCaption(message.files.map((file) => file.originalName)));

  return (
    <li className={cx("group relative flex items-start gap-2.5", own && "flex-row-reverse", grouped ? "mt-[-10px]" : "")}>
      {own ? null : grouped ? <span className="w-8 shrink-0" /> : <Avatar id={message.authorId} name={author} size={32} />}
      <div className={cx("flex min-w-0 max-w-[min(85%,36rem)] flex-col gap-1", own && "items-end")}>
        {grouped ? (
          <span className="sr-only">{author}</span>
        ) : (
          <div className="text-xs text-muted">
            {author}
            {time === null ? null : <span> · {time}</span>}
          </div>
        )}
        {showBody ? (
          <div
            className={cx(
              "px-[13px] py-2.5 text-sm leading-normal break-words [overflow-wrap:anywhere]",
              own ? "rounded-[16px_4px_16px_16px] bg-accent-strong text-white [&_a]:text-white" : "rounded-[4px_16px_16px_16px] bg-white/6",
            )}
          >
            <Markdown source={message.body} />
          </div>
        ) : null}
        {message.files.length === 0 ? null : <FileList files={message.files} own={own} />}
        {message.deletionRequest === null ? null : (
          <DeletionNote mark={message.deletionRequest} message={message} room={room} selfId={selfId} nameOf={nameOf} />
        )}
      </div>
      <MessageActions message={message} room={room} selfId={selfId} own={own} onDelete={onDelete} />
    </li>
  );
});

function CallLine({ message, nameOf, selfId }: { readonly message: Message; readonly nameOf: (id: string) => string; readonly selfId: string }) {
  const mode = message.body === "video" ? "video" : "voice";
  const who = message.authorId === selfId ? "You" : nameOf(message.authorId);
  const text = message.kind === "call_started" ? `${who} started a ${mode} call` : `${mode === "video" ? "Video" : "Voice"} call ended`;
  return (
    <li className="self-center rounded-full bg-wash px-3 py-1.5 text-xs text-muted">
      {text}
      {message.createdAt === null ? null : ` · ${formatClock(message.createdAt)}`}
    </li>
  );
}

function FileList({ files, own }: { readonly files: readonly MessageFile[]; readonly own: boolean }) {
  return (
    <ul className={cx("m-0 flex list-none flex-col gap-1.5 p-0", own && "items-end")}>
      {files.map((file) => (
        <li key={file.id}>
          {isPreviewable(file.mediaType) ? (
            <a href={fileHref(file.id)} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-[14px] border border-line">
              <img
                src={fileHref(file.id)}
                alt={file.originalName}
                loading="lazy"
                decoding="async"
                className="block max-h-72 max-w-full bg-wash object-contain"
              />
            </a>
          ) : (
            <a
              href={fileHref(file.id)}
              download={file.originalName}
              className="flex items-center gap-2.5 rounded-[14px] bg-white/6 px-3 py-2.5 text-fg no-underline hover:bg-white/10 hover:text-fg"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-[10px] bg-accent/25 text-[11px] font-semibold text-accent-soft">
                {fileBadge(file.originalName)}
              </span>
              <span className="min-w-0 text-[13px]">
                <span className="block truncate">{file.originalName}</span>
                {file.byteSize === undefined ? null : <span className="block text-xs text-muted">{formatBytes(file.byteSize)}</span>}
              </span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Who may delete: either member in a direct room; only the creator in a group room. */
export function canDelete(room: Room, selfId: string): boolean {
  return room.direct || room.creatorId === selfId;
}

function MessageActions({
  message,
  room,
  selfId,
  own,
  onDelete,
}: {
  readonly message: Message;
  readonly room: Room;
  readonly selfId: string;
  readonly own: boolean;
  readonly onDelete: (message: Message) => void;
}) {
  const client = useQueryClient();
  const request = useMutation({
    mutationFn: () => api.requestDeletion(message.id),
    onSuccess: (mark) => setMark(client, message, mark),
  });
  const items: MenuItem[] = [];
  if (canDelete(room, selfId)) items.push({ label: "Delete message", icon: "trash", danger: true, onSelect: () => onDelete(message) });
  else if (message.deletionRequest === null) {
    items.push({ label: "Ask the creator to delete", icon: "trash", onSelect: () => request.mutate() });
  }
  return (
    <div className={cx("flex flex-col gap-1 self-center", own ? "items-start" : "items-end")}>
      <Menu
        label="Message actions"
        items={items}
        align={own ? "start" : "end"}
        className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
      />
      {request.isError ? <span role="alert" className="text-xs text-coral-soft">{messageOf(request.error)}</span> : null}
    </div>
  );
}

/** A pending deletion request. Only its requester and the room creator ever see it. */
function DeletionNote({
  mark,
  message,
  room,
  selfId,
  nameOf,
}: {
  readonly mark: DeletionMark;
  readonly message: Message;
  readonly room: Room;
  readonly selfId: string;
  readonly nameOf: (id: string) => string;
}) {
  const client = useQueryClient();
  const settle = (deleted: boolean) => {
    if (deleted) removeMessage(client, room.id, message.id);
    else setMark(client, message, null);
  };
  const accept = useMutation({ mutationFn: () => api.acceptDeletion(mark.id), onSuccess: () => settle(true) });
  const decline = useMutation({ mutationFn: () => api.declineDeletion(mark.id), onSuccess: () => settle(false) });
  const cancel = useMutation({ mutationFn: () => api.cancelDeletion(mark.id), onSuccess: () => settle(false) });
  const error = accept.error ?? decline.error ?? cancel.error;
  const creator = room.creatorId === selfId;
  const mine = mark.requesterId === selfId;
  return (
    <div role="note" className="flex flex-wrap items-center gap-2 rounded-[12px] border border-amber/30 bg-amber/10 px-3 py-2 text-xs text-[#ffd59a]">
      <span>{mine ? "You asked the creator to delete this." : `${nameOf(mark.requesterId)} asked to delete this.`}</span>
      {creator && !mine ? (
        <>
          <Button size="sm" tone="quiet" className="h-7" busy={decline.isPending} onClick={() => decline.mutate()}>
            Keep it
          </Button>
          <Button size="sm" tone="danger" className="h-7" busy={accept.isPending} onClick={() => accept.mutate()}>
            Delete it
          </Button>
        </>
      ) : null}
      {mine ? (
        <Button size="sm" tone="quiet" className="h-7" busy={cancel.isPending} onClick={() => cancel.mutate()}>
          Cancel request
        </Button>
      ) : null}
      {error === null ? null : <span role="alert" className="w-full text-coral-soft">{messageOf(error)}</span>}
    </div>
  );
}

function setMark(client: ReturnType<typeof useQueryClient>, message: Message, mark: DeletionMark | null): void {
  client.setQueryData<InfiniteData<MessagePage, string | null>>(queryKeys.messages(message.roomId), (data) => {
    if (data === undefined) return data;
    return {
      ...data,
      pages: data.pages.map((page) => page.map((row) => (row.id === message.id ? { ...row, deletionRequest: mark } : row))),
    };
  });
}
