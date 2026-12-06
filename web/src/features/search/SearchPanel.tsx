import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { MessageSearchHit } from "../../lib/api/schemas.ts";
import { parseSearchQuery, searchableText, type MessageSearch } from "../../lib/search/parseQuery.ts";
import { IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import {
  buildGlobalSearch,
  EMPTY_FILTERS,
  groupHitsByRoom,
  searchDialogClass,
  type GlobalSearchDraft,
  type NamedId,
  type SearchFilters,
  type SearchSort,
} from "./globalSearchModel.ts";
import { SearchResult } from "./SearchResult.tsx";

const BOX_LIMIT = 400;
const CHIP = "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold";
const CHIP_OFF = "border-line bg-transparent text-muted";
const CHIP_ON = "border-accent/60 bg-accent/22 text-fg";

export type SearchPanelProps = {
  readonly hits: readonly MessageSearchHit[];
  readonly rooms: readonly NamedId[];
  readonly people: readonly NamedId[];
  readonly recent: readonly string[];
  readonly searching: boolean;
  readonly serverNotice: string | null;
  readonly truncated: boolean;
  readonly layout: "sheet" | "dialog";
  readonly onSearch: (request: MessageSearch | null) => void;
  readonly onRemember: (query: string) => void;
  readonly onOpen: (hit: MessageSearchHit) => void;
  readonly onClose: () => void;
};

type DraftControls = {
  readonly draft: GlobalSearchDraft;
  readonly setQuery: (query: string) => void;
  readonly setFilters: (filters: SearchFilters) => void;
  readonly setSort: (sort: SearchSort) => void;
};

type Cursor = {
  readonly activeIndex: number;
  readonly activeHit: MessageSearchHit | null;
  readonly move: (key: "ArrowDown" | "ArrowUp") => void;
  readonly focusIndex: (index: number) => void;
};

export function SearchPanel(props: SearchPanelProps) {
  const controls = useDraft(props.onSearch);
  const listId = useId();
  const optionPrefix = useId();
  const optionId = (index: number) => `${optionPrefix}-${index}`;
  const cursor = useResultCursor(props.hits, optionId);
  const choose = (hit: MessageSearchHit) => {
    remember(controls.draft.query, props.onRemember);
    props.onOpen(hit);
  };
  return (
    <div className={bodyClass(props.layout)}>
      <SearchHeader
        {...props}
        controls={controls}
        cursor={cursor}
        listId={listId}
        optionId={optionId}
        onChoose={choose}
      />
      <FilterBar controls={controls} rooms={props.rooms} people={props.people} />
      <SearchStatus {...props} draft={controls.draft} />
      <ResultList hits={props.hits} listId={listId} cursor={cursor} optionId={optionId} onChoose={choose} />
      <RecentSearches recent={props.recent} query={controls.draft.query} onPick={controls.setQuery} />
    </div>
  );
}

type DialogProps = {
  readonly open: boolean;
  readonly layout: "sheet" | "dialog";
  readonly onClose: () => void;
  readonly children: ReactNode;
};

export function SearchDialog({ open, layout, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useDialog(ref, open);
  return (
    <dialog
      ref={ref}
      aria-label="Search messages"
      data-layout={layout}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className={cx(
        "overflow-hidden border border-line-strong bg-panel p-0 text-fg shadow-[var(--shadow-shell)] open:animate-rise",
        searchDialogClass(layout),
      )}
    >
      {open ? children : null}
    </dialog>
  );
}

function useDialog(ref: { readonly current: HTMLDialogElement | null }, open: boolean): void {
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open, ref]);
}

function useDraft(onSearch: (request: MessageSearch | null) => void): DraftControls {
  const [draft, setDraft] = useState<GlobalSearchDraft>({ query: "", filters: EMPTY_FILTERS, sort: "relevance" });
  const publish = (next: GlobalSearchDraft) => {
    setDraft(next);
    onSearch(buildGlobalSearch(next).request);
  };
  return {
    draft,
    setQuery: (query) => publish({ ...draft, query }),
    setFilters: (filters) => publish({ ...draft, filters }),
    setSort: (sort) => publish({ ...draft, sort }),
  };
}

function useResultCursor(hits: readonly MessageSearchHit[], optionId: (index: number) => string): Cursor {
  const [active, setActive] = useState(0);
  const hitKey = hits.map((row) => row.id).join("\n");
  useEffect(() => {
    setActive(0);
  }, [hitKey]);
  const activeIndex = hits.length === 0 ? -1 : Math.min(active, hits.length - 1);
  const focusIndex = (index: number) => {
    setActive(index);
    document.getElementById(optionId(index))?.scrollIntoView({ block: "nearest" });
  };
  const move = (key: "ArrowDown" | "ArrowUp") => {
    if (hits.length === 0) return;
    const step = key === "ArrowDown" ? 1 : -1;
    focusIndex((activeIndex + step + hits.length) % hits.length);
  };
  return { activeIndex, activeHit: activeIndex < 0 ? null : (hits[activeIndex] ?? null), move, focusIndex };
}

function bodyClass(layout: "sheet" | "dialog"): string {
  return layout === "sheet" ? "flex h-full min-h-0 flex-col" : "flex max-h-[min(80dvh,40rem)] min-h-0 flex-col";
}

type HeaderProps = SearchPanelProps & {
  readonly controls: DraftControls;
  readonly cursor: Cursor;
  readonly listId: string;
  readonly optionId: (index: number) => string;
  readonly onChoose: (hit: MessageSearchHit) => void;
};

function SearchHeader(props: HeaderProps) {
  const { controls, cursor } = props;
  const inputId = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => onQueryKey(event, props);
  return (
    <div
      className={cx(
        "flex items-center gap-3 border-b border-line px-4",
        props.layout === "sheet" && "pt-[env(safe-area-inset-top)]",
      )}
    >
      <Icon name="search" size={18} className="shrink-0 text-faint" />
      <label htmlFor={inputId} className="sr-only">
        Search messages
      </label>
      <input
        id={inputId}
        role="combobox"
        aria-label="Search messages"
        aria-expanded={props.hits.length > 0}
        aria-controls={props.listId}
        aria-autocomplete="list"
        aria-activedescendant={cursor.activeIndex === -1 ? undefined : props.optionId(cursor.activeIndex)}
        value={controls.draft.query}
        onChange={(event) => controls.setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search messages"
        autoComplete="off"
        spellCheck={false}
        maxLength={BOX_LIMIT}
        className="h-14 min-w-0 flex-1 border-0 bg-transparent text-base text-fg outline-none placeholder:text-faint"
      />
      <IconButton icon="close" size="sm" label="Close search" onClick={props.onClose} />
    </div>
  );
}

function onQueryKey(event: KeyboardEvent<HTMLInputElement>, props: HeaderProps): void {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    props.cursor.move(event.key);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    const hit = props.cursor.activeHit;
    if (hit !== null) props.onChoose(hit);
    else remember(props.controls.draft.query, props.onRemember);
    return;
  }
  if (event.key !== "Escape") return;
  event.preventDefault();
  props.onClose();
}

function remember(query: string, onRemember: (query: string) => void): void {
  const text = searchableText(parseSearchQuery(query));
  if (text !== null) onRemember(text);
}

type FilterBarProps = {
  readonly controls: DraftControls;
  readonly rooms: readonly NamedId[];
  readonly people: readonly NamedId[];
};

function FilterBar({ controls, rooms, people }: FilterBarProps) {
  const filters = controls.draft.filters;
  const apply = (next: SearchFilters) => controls.setFilters(next);
  return (
    <div role="group" aria-label="Search filters" className="flex flex-wrap items-center gap-1 px-4 py-2">
      <ChipSelect
        label="Room"
        emptyLabel="Any room"
        value={filters.roomId}
        options={rooms}
        onChange={(roomId) => apply({ ...filters, roomId })}
      />
      <ChipSelect
        label="Person"
        emptyLabel="Anyone"
        value={filters.authorId}
        options={people}
        onChange={(authorId) => apply({ ...filters, authorId })}
      />
      <FilterButton
        label="Has file"
        pressed={filters.hasFile}
        onClick={() => apply({ ...filters, hasFile: !filters.hasFile })}
      />
      <DateField label="After" value={filters.afterDay} onChange={(afterDay) => apply({ ...filters, afterDay })} />
      <DateField label="Before" value={filters.beforeDay} onChange={(beforeDay) => apply({ ...filters, beforeDay })} />
      <SortChips sort={controls.draft.sort} onSort={controls.setSort} />
    </div>
  );
}

function ChipSelect(props: {
  readonly label: string;
  readonly emptyLabel: string;
  readonly value: string | null;
  readonly options: readonly NamedId[];
  readonly onChange: (id: string | null) => void;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value ?? ""}
      onChange={(event) => props.onChange(event.target.value.length === 0 ? null : event.target.value)}
      className={cx(CHIP, "bg-panel", props.value === null ? CHIP_OFF : CHIP_ON)}
    >
      <option value="">{props.emptyLabel}</option>
      {props.options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

type PressedButton = { readonly label: string; readonly pressed: boolean; readonly onClick: () => void };

function FilterButton({ label, pressed, onClick }: PressedButton) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className={cx(CHIP, pressed ? CHIP_ON : CHIP_OFF)}>
      {label}
    </button>
  );
}

type DateFieldProps = {
  readonly label: string;
  readonly value: string;
  readonly onChange: (day: string) => void;
};

function DateField({ label, value, onChange }: DateFieldProps) {
  return (
    <label className={cx(CHIP, value.length === 0 ? CHIP_OFF : CHIP_ON)}>
      {label}
      <input
        type="date"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="bg-transparent text-fg outline-none"
      />
    </label>
  );
}

function SortChips({ sort, onSort }: { readonly sort: SearchSort; readonly onSort: (sort: SearchSort) => void }) {
  return (
    <div role="group" aria-label="Sort results" className="ms-auto flex gap-1">
      <FilterButton label="Relevance" pressed={sort === "relevance"} onClick={() => onSort("relevance")} />
      <FilterButton label="Date" pressed={sort === "recent"} onClick={() => onSort("recent")} />
    </div>
  );
}

type StatusProps = {
  readonly searching: boolean;
  readonly serverNotice: string | null;
  readonly truncated: boolean;
  readonly hits: readonly MessageSearchHit[];
  readonly draft: GlobalSearchDraft;
};

function SearchStatus(props: StatusProps) {
  const built = useMemo(() => buildGlobalSearch(props.draft), [props.draft]);
  return (
    <div className="flex flex-col gap-2 px-4">
      {props.searching ? <p role="status" className="m-0 text-xs text-muted">Searching messages.</p> : null}
      {props.serverNotice !== null ? <ErrorNote>{props.serverNotice}</ErrorNote> : null}
      {built.notice !== null ? <p role="status" className="m-0 text-xs text-muted">{built.notice}</p> : null}
      {emptyCopy(props, built.request)}
      {props.truncated && props.hits.length > 0 ? <MoreMatches /> : null}
    </div>
  );
}

function MoreMatches() {
  return <p className="m-0 text-xs text-muted">More matches exist. Add a word to narrow them.</p>;
}

function emptyCopy(props: StatusProps, request: MessageSearch | null): ReactNode {
  if (props.searching || props.serverNotice !== null || request === null || props.hits.length > 0) return null;
  return <p role="status" className="m-0 text-sm text-muted">No messages match.</p>;
}

function ResultList(props: {
  readonly hits: readonly MessageSearchHit[];
  readonly listId: string;
  readonly cursor: Cursor;
  readonly optionId: (index: number) => string;
  readonly onChoose: (hit: MessageSearchHit) => void;
}) {
  if (props.hits.length === 0) return null;
  const groups = groupHitsByRoom(props.hits);
  return (
    <div id={props.listId} role="listbox" aria-label="Message results" className="min-h-0 flex-1 overflow-y-auto p-2">
      {groups.map((group) => (
        <section key={group.roomId} role="group" aria-label={group.roomName} className="pb-1">
          <h3 className="m-0 px-3 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-faint uppercase">
            {group.roomName}
          </h3>
          {group.hits.map((row) => (
            <ResultRow
              key={row.id}
              row={row}
              hits={props.hits}
              cursor={props.cursor}
              optionId={props.optionId}
              onChoose={props.onChoose}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function ResultRow(props: {
  readonly row: MessageSearchHit;
  readonly hits: readonly MessageSearchHit[];
  readonly cursor: Cursor;
  readonly optionId: (index: number) => string;
  readonly onChoose: (hit: MessageSearchHit) => void;
}) {
  const position = props.hits.findIndex((candidate) => candidate.id === props.row.id);
  return (
    <SearchResult
      hit={props.row}
      selected={position === props.cursor.activeIndex}
      optionId={props.optionId(position)}
      onSelect={() => props.onChoose(props.row)}
      onHover={() => props.cursor.focusIndex(position)}
    />
  );
}

type RecentProps = {
  readonly recent: readonly string[];
  readonly query: string;
  readonly onPick: (query: string) => void;
};

function RecentSearches({ recent, query, onPick }: RecentProps) {
  if (query.trim().length > 0 || recent.length === 0) return null;
  return (
    <ul aria-label="Recent searches" className="m-0 flex list-none flex-wrap gap-1 px-4 pb-3">
      {recent.map((entry) => (
        <li key={entry}>
          <button type="button" onClick={() => onPick(entry)} className={cx(CHIP, CHIP_OFF)}>
            {entry}
          </button>
        </li>
      ))}
    </ul>
  );
}
