import type { MessageSearchHit } from "../../lib/api/schemas.ts";
import { fileBadge } from "../../lib/files.ts";
import { formatWhen } from "../../lib/format.ts";
import { SnippetText } from "../../lib/search/snippet.tsx";
import { cx } from "../../ui/cx.ts";

type SearchFile = MessageSearchHit["files"][number];

type SearchResultProps = {
  readonly hit: MessageSearchHit;
  readonly selected: boolean;
  readonly optionId: string;
  readonly onSelect: () => void;
  readonly onHover: () => void;
};

export function SearchResult({ hit, selected, optionId, onSelect, onHover }: SearchResultProps) {
  return (
    <div
      id={optionId}
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      onPointerMove={() => {
        if (!selected) onHover();
      }}
      className={cx(
        "flex cursor-pointer flex-col gap-1 rounded-control px-3 py-2",
        selected && "bg-accent/22 outline outline-1 outline-accent/50",
      )}
    >
      <p className="m-0 flex items-baseline gap-2 text-xs text-muted">
        <span className="font-medium text-fg">{hit.author.displayName}</span>
        <time dateTime={new Date(hit.createdAt).toISOString()}>{formatWhen(hit.createdAt)}</time>
      </p>
      {hit.snippet.length > 0 ? (
        <p className="m-0 text-sm text-fg">
          <SnippetText snippet={hit.snippet} />
        </p>
      ) : null}
      <FileCards files={hit.files} />
    </div>
  );
}

function FileCards({ files }: { readonly files: readonly SearchFile[] }) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Files" className="m-0 flex list-none flex-col gap-1.5 p-0">
      {files.map((file) => (
        <li key={file.id}>
          <FileCard file={file} />
        </li>
      ))}
    </ul>
  );
}

function FileCard({ file }: { readonly file: SearchFile }) {
  return (
    <div className="flex items-center gap-2.5 rounded-[14px] bg-wash-strong px-3 py-2.5">
      <span
        className={cx(
          "grid size-9 shrink-0 place-items-center rounded-[10px]",
          "bg-accent/25 text-[11px] font-semibold text-accent-soft",
        )}
      >
        {fileBadge(file.originalName)}
      </span>
      <span className="min-w-0 text-[13px]">
        <span className="block truncate">{file.originalName}</span>
        {file.snippet.length > 0 ? (
          <span className="block truncate text-xs text-muted">
            <SnippetText snippet={file.snippet} />
          </span>
        ) : null}
      </span>
    </div>
  );
}
