import { useEffect, useId, useRef, type KeyboardEvent, type RefObject } from "react";
import { SnippetText } from "../../lib/search/snippet.tsx";
import { Button, IconButton } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";

/** The server rejects `q` past 200 characters. The box also holds the filter words. */
const SEARCH_BOX_LIMIT = 400;

type RoomSearchBarProps = {
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly announcement: string;
  readonly snippet: string;
  readonly notice: string | null;
  readonly focusToken: number;
  readonly onStep: (direction: "next" | "previous") => void;
  readonly onClose: () => void;
};

type RowProps = {
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly announcement: string;
  readonly noticeId: string;
  readonly notice: string | null;
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly inputId: string;
  readonly onStep: (direction: "next" | "previous") => void;
  readonly onClose: () => void;
};

export function RoomSearchBar(props: RoomSearchBarProps) {
  const inputId = useId();
  const noticeId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  useSearchFocus(inputRef, props.focusToken);
  return (
    <div className="flex flex-col gap-1 px-4 pb-2 md:px-5">
      <SearchRow {...props} inputRef={inputRef} inputId={inputId} noticeId={noticeId} />
      <SearchSnippet snippet={props.snippet} />
      <SearchNotice notice={props.notice} noticeId={noticeId} />
    </div>
  );
}

function useSearchFocus(inputRef: RefObject<HTMLInputElement | null>, focusToken: number): void {
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusToken, inputRef]);
}

const FIELD_CLASS = [
  "h-10 w-full rounded-control border border-field-border bg-wash ps-9 pe-3",
  "text-sm text-fg outline-none placeholder:text-faint",
  "focus:border-accent focus:ring-4 focus:ring-accent/25",
].join(" ");

function SearchRow(props: RowProps) {
  return (
    <div role="search" className="flex flex-wrap items-center gap-2">
      <SearchField {...props} />
      <MatchCount announcement={props.announcement} />
      <StepButtons onStep={props.onStep} onClose={props.onClose} />
    </div>
  );
}

function SearchField(props: RowProps) {
  return (
    <>
      <label htmlFor={props.inputId} className="sr-only">
        Search this room
      </label>
      <div className="relative min-w-0 flex-1 basis-40">
        <Icon
          name="search"
          size={16}
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
        />
        <SearchInput {...props} />
      </div>
    </>
  );
}

function SearchInput(props: RowProps) {
  const describedBy = props.notice === null ? undefined : props.noticeId;
  return (
    <input
      ref={props.inputRef}
      id={props.inputId}
      type="search"
      value={props.query}
      onChange={(event) => props.onQuery(event.target.value)}
      onKeyDown={(event) => onSearchKey(event, props.onStep, props.onClose)}
      placeholder="Words, from:, has:file, before:, after:"
      autoComplete="off"
      spellCheck={false}
      maxLength={SEARCH_BOX_LIMIT}
      aria-describedby={describedBy}
      className={FIELD_CLASS}
    />
  );
}

function onSearchKey(
  event: KeyboardEvent<HTMLInputElement>,
  onStep: (direction: "next" | "previous") => void,
  onClose: () => void,
): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    onClose();
    return;
  }
  if (event.key !== "Enter") return;
  event.preventDefault();
  onStep(event.shiftKey ? "previous" : "next");
}

function MatchCount({ announcement }: { readonly announcement: string }) {
  return (
    <>
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </p>
      <span aria-hidden="true" className="shrink-0 text-xs text-muted">
        {announcement}
      </span>
    </>
  );
}

function StepButtons(props: { readonly onStep: RowProps["onStep"]; readonly onClose: () => void }) {
  return (
    <>
      <Button size="sm" tone="quiet" onClick={() => props.onStep("previous")}>
        Previous
      </Button>
      <Button size="sm" tone="quiet" onClick={() => props.onStep("next")}>
        Next
      </Button>
      <IconButton icon="close" size="sm" label="Close search" onClick={props.onClose} />
    </>
  );
}

function SearchSnippet({ snippet }: { readonly snippet: string }) {
  if (snippet.length === 0) return null;
  return (
    <p className="m-0 truncate text-xs text-muted">
      <SnippetText snippet={snippet} />
    </p>
  );
}

function SearchNotice({ notice, noticeId }: { readonly notice: string | null; readonly noticeId: string }) {
  if (notice === null) return null;
  return (
    <p id={noticeId} className="m-0 text-xs text-muted">
      {notice}
    </p>
  );
}
