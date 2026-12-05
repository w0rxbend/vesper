import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import type { SwitcherGroup, SwitcherItem } from "./switcherModel.ts";

type SwitcherPanelProps = {
  readonly search: (query: string) => readonly SwitcherGroup[];
  readonly onSelect: (item: SwitcherItem) => void;
  readonly onClose: () => void;
  /** Draws the leading picture of an item. */
  readonly renderIcon: (item: SwitcherItem) => ReactNode;
};

/**
 * The switcher body, built on the ARIA combobox pattern: focus stays in the text field, the arrow
 * keys move the active option (aria-activedescendant), Enter opens it, and Escape closes.
 */
export function SwitcherPanel({ search, onSelect, onClose, renderIcon }: SwitcherPanelProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const optionPrefix = useId();
  const groups = useMemo(() => search(query), [search, query]);
  const items = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const activeIndex = items.length === 0 ? -1 : Math.min(active, items.length - 1);
  const optionId = (index: number) => `${optionPrefix}-${index}`;

  const moveTo = (index: number) => {
    setActive(index);
    // Keep the active option in view; options are found by id since they live in groups.
    document.getElementById(optionId(index))?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      moveTo((activeIndex + step + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = items[activeIndex];
      if (item !== undefined) onSelect(item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  let index = -1;
  return (
    <div className="flex max-h-[min(70dvh,34rem)] flex-col">
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Icon name="search" size={18} className="shrink-0 text-faint" />
        <input
          role="combobox"
          aria-label="Search rooms and people"
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex === -1 ? undefined : optionId(activeIndex)}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Jump to a room or person"
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          // The dialog focuses the first focusable element when it opens; this is it.
          className="h-14 min-w-0 flex-1 border-0 bg-transparent text-base text-fg outline-none placeholder:text-faint"
        />
        <kbd className="hidden rounded-[6px] border border-line-strong px-1.5 py-0.5 font-sans text-[11px] text-muted sm:block">Esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="Rooms and people" className="min-h-0 flex-1 overflow-y-auto p-2 scroll-quiet">
        {items.length === 0 ? (
          <p role="status" className="m-0 px-3 py-6 text-center text-sm text-muted">
            {query.trim().length === 0 ? "No rooms or favorites yet." : `Nothing matches “${query.trim()}”.`}
          </p>
        ) : (
          groups.map((group) => (
            <div key={group.label} role="group" aria-label={group.label} className="pb-1">
              <div aria-hidden="true" className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-[0.06em] text-faint uppercase">
                {group.label}
              </div>
              {group.items.map((item) => {
                index += 1;
                const position = index;
                const selected = position === activeIndex;
                return (
                  <div
                    key={item.key}
                    id={optionId(position)}
                    role="option"
                    aria-selected={selected}
                    onPointerMove={() => {
                      if (!selected) setActive(position);
                    }}
                    onClick={() => onSelect(item)}
                    className={cx("flex cursor-pointer items-center gap-3 rounded-control px-3 py-2", selected && "bg-accent/22 outline outline-1 outline-accent/50")}
                  >
                    {renderIcon(item)}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">{item.label}</span>
                      <span className="block truncate text-xs text-muted">{item.detail}</span>
                    </span>
                    {selected ? <Icon name="chevronRight" size={16} className="shrink-0 text-muted" /> : null}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
      <p className="m-0 hidden border-t border-line px-4 py-2 text-xs text-muted sm:block">
        <kbd className="font-sans">↑</kbd> <kbd className="font-sans">↓</kbd> to move, <kbd className="font-sans">Enter</kbd> to open. Alt+↑/↓ moves between rooms anywhere; add Shift for unread rooms.
      </p>
    </div>
  );
}
