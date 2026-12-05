import { useQuery } from "@tanstack/react-query";
import { memo, type ReactNode } from "react";
import { NavLink } from "react-router";
import { useSelf } from "../../app/session.tsx";
import { useViewTransition } from "../../app/motion.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import type { RoomSummary } from "../../lib/api/schemas.ts";
import { formatWhen } from "../../lib/format.ts";
import { Avatar } from "../../ui/Avatar.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { PersonAvatar } from "../people/PersonAvatar.tsx";
import { isLive, roomTitle } from "./roomListModel.ts";

type RoomRowProps = {
  readonly room: RoomSummary;
  readonly pinned: boolean;
  readonly onTogglePin: (roomId: string) => void;
  readonly onOpen?: () => void;
  /** The drag handle, for pinned rooms. */
  readonly handle?: ReactNode;
  readonly dimmed?: boolean;
};

/** One room in the list: avatar, title, last message, time, unread count, and live call. */
export const RoomRow = memo(function RoomRow({ room, pinned, onTogglePin, onOpen, handle, dimmed = false }: RoomRowProps) {
  const self = useSelf();
  const transition = useViewTransition();
  const title = roomTitle(room);
  const unread = room.unreadCount > 0;
  const when = room.lastMessage?.createdAt ?? null;
  return (
    <div className={cx("group relative flex items-center gap-1 rounded-control", dimmed && "opacity-45")}>
      {handle}
      <NavLink
        to={`/rooms/${room.id}`}
        viewTransition={transition}
        onClick={onOpen}
        className={({ isActive }) =>
          cx(
            "flex min-w-0 flex-1 items-center gap-3 rounded-control px-2.5 py-row text-fg no-underline transition-colors duration-150 hover:bg-wash-strong hover:text-fg",
            isActive && "bg-accent/18 hover:bg-accent/22",
          )
        }
      >
        {room.kind === "direct" && room.peer !== null ? (
          <PersonAvatar id={room.peer.id} name={title} avatarUrl={room.peer.avatarUrl} size={38} />
        ) : (
          <Avatar id={room.id} name={title} size={38} shape="square" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline gap-2">
            <span className={cx("min-w-0 flex-1 truncate text-sm", unread ? "font-bold text-fg" : "font-medium text-fg-soft")}>{title}</span>
            {when === null ? null : (
              <time dateTime={new Date(when).toISOString()} className={cx("shrink-0 text-[11px] group-hover:[@media(hover:hover)]:invisible", unread ? "font-semibold text-fg-soft" : "text-faint")}>
                {formatWhen(when)}
              </time>
            )}
          </span>
          <span className="flex items-center gap-2">
            <span className={cx("min-w-0 flex-1 truncate text-[13px]", unread ? "text-fg-soft" : "text-muted")}>{previewLine(room, self.id)}</span>
            {isLive(room) ? <LiveBadge room={room} /> : null}
            {unread ? <UnreadBadge count={room.unreadCount} /> : null}
          </span>
        </span>
      </NavLink>
      <button
        type="button"
        aria-pressed={pinned}
        aria-label={pinned ? `Unpin ${title}` : `Pin ${title}`}
        title={pinned ? "Unpin" : "Pin to the top"}
        onClick={() => onTogglePin(room.id)}
        className={cx(
          "grid size-8 shrink-0 cursor-pointer place-items-center rounded-chip text-muted transition-opacity hover:bg-wash-hover hover:text-fg",
          "[@media(hover:hover)]:absolute [@media(hover:hover)]:end-2 [@media(hover:hover)]:top-1.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100",
          pinned && "text-accent-soft",
        )}
      >
        <Icon name="pin" size={15} filled={pinned} />
      </button>
    </div>
  );
});

export function UnreadBadge({ count }: { readonly count: number }) {
  return (
    <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-accent-strong px-1.5 text-[11px] leading-none font-bold text-on-accent">
      {count > 99 ? "99+" : count}
      <span className="sr-only">{count === 1 ? " unread message" : " unread messages"}</span>
    </span>
  );
}

/** "Live · 3": a call is up. The count comes from the room detail, which call frames keep current. */
function LiveBadge({ room }: { readonly room: RoomSummary }) {
  const detail = useQuery({ queryKey: queryKeys.room(room.id), queryFn: () => api.room(room.id), staleTime: 30_000 });
  const count = detail.data?.call?.participants.length ?? 0;
  const mode = room.callMode === "video" ? "video" : "voice";
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-coral/16 px-2 py-0.5 text-[11px] font-semibold text-coral-soft">
      <span aria-hidden="true" className="size-1.5 rounded-full bg-coral motion-safe:animate-pulse" />
      <span className="sr-only">{`Live ${mode} call`}</span>
      <span aria-hidden="true">Live</span>
      {count > 0 ? (
        <>
          <span aria-hidden="true">· {count}</span>
          <span className="sr-only">{`, ${count} in`}</span>
        </>
      ) : null}
    </span>
  );
}

export function previewLine(room: RoomSummary, selfId: string): string {
  const last = room.lastMessage;
  if (last === null) return "No messages yet";
  if (last.kind === "call_started") return `${last.body === "video" ? "Video" : "Voice"} call started`;
  if (last.kind === "call_ended") return "Call ended";
  const author = last.authorId === selfId ? "You: " : "";
  return `${author}${last.body.replace(/[*_~`#>]/g, "").replace(/\s+/g, " ").slice(0, 120)}`;
}
