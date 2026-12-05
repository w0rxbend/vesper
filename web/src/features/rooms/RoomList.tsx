import { useDeferredValue, useId, useMemo, useRef, useState } from "react";
import { messageOf } from "../../lib/api/http.ts";
import type { RoomSummary } from "../../lib/api/schemas.ts";
import { Button, IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { NewRoomDialog } from "./NewRoomDialog.tsx";
import { arrangeRooms, FILTER_LABEL, passesFilter, ROOM_FILTERS, type RoomFilter } from "./roomListModel.ts";
import { RoomRow } from "./RoomRow.tsx";
import { usePinnedRooms, useRooms } from "./rooms.ts";
import { usePinnedReorder } from "./usePinnedReorder.ts";

type RoomListProps = {
  /** "sidebar" on desktop beside the page; "page" fills the phone screen. */
  readonly variant: "sidebar" | "page";
  readonly onCollapse?: () => void;
};

/**
 * Every room of the account: search, filters, sort, the pinned section with its own order, and
 * per-room unread counts and live calls.
 */
export function RoomList({ variant, onCollapse }: RoomListProps) {
  const rooms = useRooms();
  const pins = usePinnedRooms();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [filter, setFilter] = useState<RoomFilter>("all");
  const [creating, setCreating] = useState(false);
  const headingId = useId();
  const searchId = useId();
  const all = rooms.data;

  const arranged = useMemo(
    () => arrangeRooms(all ?? [], { query: deferredQuery, filter, sort: pins.sort, pinned: pins.pinned }),
    [all, deferredQuery, filter, pins.sort, pins.pinned],
  );

  return (
    <section aria-labelledby={headingId} className={cx("flex min-h-0 flex-1 flex-col", variant === "page" && "w-full")}>
      <header className="flex items-center gap-1.5 px-panel pt-panel pb-3">
        <h2 id={headingId} className={cx("m-0 flex-1 font-semibold", variant === "page" ? "text-[28px]" : "text-lg")}>
          Rooms
        </h2>
        <SortToggle sort={pins.sort} onSort={pins.setSort} />
        <IconButton icon="plus" size="sm" label="New room" onClick={() => setCreating(true)} />
        {onCollapse === undefined ? null : <IconButton icon="panel" size="sm" label="Hide the room list" onClick={onCollapse} />}
      </header>
      <div className="flex flex-col gap-2.5 px-panel pb-3">
        <label htmlFor={searchId} className="sr-only">
          Search rooms
        </label>
        <div className="relative">
          <Icon name="search" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search rooms and people"
            autoComplete="off"
            spellCheck={false}
            maxLength={80}
            className="h-10 w-full rounded-control border border-field-border bg-wash ps-9 pe-3 text-sm text-fg outline-none placeholder:text-faint focus:border-accent focus:ring-4 focus:ring-accent/25"
          />
        </div>
        <FilterBar rooms={all ?? []} filter={filter} onFilter={setFilter} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 scroll-quiet">
        {all === undefined ? (
          rooms.isError ? (
            <div className="flex flex-col items-start gap-3 px-2">
              <ErrorNote>Your rooms could not load. {messageOf(rooms.error)}</ErrorNote>
              <Button size="sm" icon="refresh" onClick={() => void rooms.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <RoomListSkeleton />
          )
        ) : all.length === 0 ? (
          <EmptyRooms onCreate={() => setCreating(true)} />
        ) : arranged.pinned.length === 0 && arranged.others.length === 0 ? (
          <p role="status" className="m-0 px-3 py-6 text-center text-sm text-muted">
            {deferredQuery.trim().length > 0 ? `No room matches “${deferredQuery.trim()}”.` : `No ${FILTER_LABEL[filter].toLowerCase()} rooms right now.`}
          </p>
        ) : (
          <>
            {arranged.pinned.length > 0 ? <PinnedSection rooms={arranged.pinned} /> : null}
            <RoomSection
              title={deferredQuery.trim().length > 0 ? "Results" : arranged.pinned.length > 0 ? "Other rooms" : null}
              rooms={arranged.others}
              isPinned={pins.isPinned}
              onTogglePin={pins.toggle}
            />
          </>
        )}
      </div>
      <NewRoomDialog open={creating} onClose={() => setCreating(false)} />
    </section>
  );
}

function SortToggle({ sort, onSort }: { readonly sort: "activity" | "name"; readonly onSort: (sort: "activity" | "name") => void }) {
  const next = sort === "activity" ? "name" : "activity";
  return (
    <button
      type="button"
      onClick={() => onSort(next)}
      aria-label={sort === "activity" ? "Sorted by recent activity. Sort by name" : "Sorted by name. Sort by recent activity"}
      title={sort === "activity" ? "Sort by name" : "Sort by recent activity"}
      className="flex h-9 cursor-pointer items-center gap-1.5 rounded-chip px-2 text-xs font-semibold text-muted hover:bg-wash-strong hover:text-fg"
    >
      <Icon name="sort" size={15} />
      {sort === "activity" ? "Recent" : "A–Z"}
    </button>
  );
}

function FilterBar({ rooms, filter, onFilter }: { readonly rooms: readonly RoomSummary[]; readonly filter: RoomFilter; readonly onFilter: (filter: RoomFilter) => void }) {
  const counts = useMemo(
    () => Object.fromEntries(ROOM_FILTERS.map((name) => [name, rooms.filter((room) => passesFilter(room, name)).length])) as Record<RoomFilter, number>,
    [rooms],
  );
  return (
    <div role="group" aria-label="Show rooms" className="flex flex-wrap gap-1">
      {ROOM_FILTERS.map((name) => {
        const showCount = (name === "unread" || name === "live") && counts[name] > 0;
        return (
          <button
            key={name}
            type="button"
            aria-pressed={filter === name}
            onClick={() => onFilter(name)}
            className={cx(
              "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition-colors",
              filter === name ? "border-accent/60 bg-accent/22 text-fg" : "border-line bg-transparent text-muted hover:bg-wash-strong hover:text-fg",
            )}
          >
            {FILTER_LABEL[name]}
            {showCount ? <span className="text-[11px] font-bold text-fg-soft">{counts[name] > 99 ? "99+" : counts[name]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function SectionTitle({ id, children }: { readonly id: string; readonly children: string }) {
  return (
    <h3 id={id} className="m-0 px-2.5 pt-3 pb-1.5 font-sans text-[11px] font-semibold tracking-[0.06em] text-faint uppercase">
      {children}
    </h3>
  );
}

function RoomSection({
  title,
  rooms,
  isPinned,
  onTogglePin,
}: {
  readonly title: string | null;
  readonly rooms: readonly RoomSummary[];
  readonly isPinned: (roomId: string) => boolean;
  readonly onTogglePin: (roomId: string) => void;
}) {
  const id = useId();
  if (rooms.length === 0) return null;
  return (
    <section aria-labelledby={title === null ? undefined : id} aria-label={title === null ? "All rooms" : undefined}>
      {title === null ? null : <SectionTitle id={id}>{title}</SectionTitle>}
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {rooms.map((room) => (
          <li key={room.id}>
            <RoomRow room={room} pinned={isPinned(room.id)} onTogglePin={onTogglePin} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function PinnedSection({ rooms }: { readonly rooms: readonly RoomSummary[] }) {
  const pins = usePinnedRooms();
  const listRef = useRef<HTMLUListElement>(null);
  const headingId = useId();
  const helpId = useId();
  // The visible order: pinned rooms the filter hides keep their saved place but are not moved here.
  const order = useMemo(() => rooms.map((room) => room.id), [rooms]);
  const reorder = usePinnedReorder({
    order,
    listRef,
    move: (roomId, toIndex) => {
      const target = order[toIndex];
      pins.move(roomId, target === undefined ? pins.pinned.length : pins.pinned.indexOf(target));
    },
    restore: pins.restore,
  });
  return (
    <section aria-labelledby={headingId}>
      <SectionTitle id={headingId}>Pinned</SectionTitle>
      <p id={helpId} className="sr-only">
        To reorder, focus a room's handle, press Space, move it with the arrow keys, and press Space again.
      </p>
      <ul ref={listRef} className="relative m-0 flex list-none flex-col gap-0.5 p-0">
        {rooms.map((room, index) => {
          const title = room.peer?.displayName ?? room.name;
          return (
            <li key={room.id} data-pin-row="" className="relative">
              {reorder.dropIndex === index && reorder.moving !== room.id ? <DropLine edge="top" /> : null}
              <RoomRow
                room={room}
                pinned
                onTogglePin={pins.toggle}
                dimmed={reorder.moving === room.id && reorder.dropIndex !== null}
                handle={
                  <button
                    type="button"
                    aria-label={`Reorder ${title}`}
                    aria-describedby={helpId}
                    {...reorder.handleProps(room.id, title)}
                    className={cx(
                      "grid h-10 w-5 shrink-0 cursor-grab touch-none place-items-center rounded-[8px] text-faint hover:text-fg active:cursor-grabbing",
                      "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100",
                      reorder.moving === room.id && "!opacity-100 bg-accent/25 text-fg",
                    )}
                  >
                    <Icon name="grip" size={14} />
                  </button>
                }
              />
              {reorder.dropIndex === rooms.length && index === rooms.length - 1 ? <DropLine edge="bottom" /> : null}
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="sr-only">
        {reorder.announcement}
      </p>
    </section>
  );
}

function DropLine({ edge }: { readonly edge: "top" | "bottom" }) {
  return <span aria-hidden="true" className={cx("pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent", edge === "top" ? "-top-px" : "-bottom-px")} />;
}

function RoomListSkeleton() {
  return (
    <div role="status" aria-label="Loading rooms" className="flex flex-col gap-1 px-1 pt-1">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-2 py-2">
          <span className="size-[38px] shrink-0 animate-pulse rounded-control bg-wash-strong motion-reduce:animate-none" />
          <span className="flex flex-1 flex-col gap-1.5">
            <span className="h-3 w-2/3 animate-pulse rounded-full bg-wash-strong motion-reduce:animate-none" />
            <span className="h-2.5 w-11/12 animate-pulse rounded-full bg-wash motion-reduce:animate-none" />
          </span>
        </div>
      ))}
    </div>
  );
}

function EmptyRooms({ onCreate }: { readonly onCreate: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 px-3 py-4">
      <p className="m-0 text-sm leading-relaxed text-muted">No rooms yet. Start one, or open a direct room with a contact from People.</p>
      <Button size="sm" tone="primary" icon="plus" onClick={onCreate}>
        New room
      </Button>
    </div>
  );
}
