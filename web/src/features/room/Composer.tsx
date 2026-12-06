import { useEffect, useId, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { attachRefusal, fileBadge, FILES_PER_MESSAGE, isPreviewable } from "../../lib/files.ts";
import { formatBytes } from "../../lib/format.ts";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { attachmentCaption } from "./useRoomMessages.ts";

/** Messages are capped well under the 64 KiB request body limit. */
const MESSAGE_MAX = 8_000;
const MAX_HEIGHT_PX = 200;

type Attachment = { readonly id: string; readonly file: File; readonly previewUrl: string | null };

type ComposerProps = {
  readonly roomName: string;
  readonly onSend: (body: string, files: readonly File[]) => void;
  /** Files dropped anywhere on the room log arrive here. */
  readonly dropped: readonly File[];
  readonly onDroppedTaken: () => void;
  readonly uploadErrors: readonly string[];
};

export function Composer({ roomName, onSend, dropped, onDroppedTaken, uploadErrors }: ComposerProps) {
  const textId = useId();
  const hintId = useId();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [refusals, setRefusals] = useState<readonly string[]>([]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;

  const addFiles = (files: readonly File[]) => {
    const refused: string[] = [];
    const accepted: Attachment[] = [];
    for (const file of files) {
      const refusal = attachRefusal(file);
      if (refusal !== null) refused.push(refusal);
      else accepted.push({ id: crypto.randomUUID(), file, previewUrl: isPreviewable(file.type) ? URL.createObjectURL(file) : null });
    }
    const room = FILES_PER_MESSAGE - attachmentsRef.current.length;
    if (accepted.length > room) {
      refused.push(`Up to ${FILES_PER_MESSAGE} files per message.`);
      accepted.splice(room).forEach(revoke);
    }
    setRefusals(refused);
    setAttachments((current) => [...current, ...accepted]);
  };

  // Take files dropped on the log.
  useEffect(() => {
    if (dropped.length === 0) return;
    addFiles(dropped);
    onDroppedTaken();
    textRef.current?.focus();
    // addFiles reads only refs and state setters, so it is not a dependency.
  }, [dropped, onDroppedTaken]);

  // Release preview images when the composer goes away.
  useEffect(() => () => attachmentsRef.current.forEach(revoke), []);

  useEffect(() => {
    const area = textRef.current;
    if (area === null) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(area.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);

  const canSend = (text.trim().length > 0 || attachments.length > 0) && text.length <= MESSAGE_MAX;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    const files = attachments.map((attachment) => attachment.file);
    const body = text.trim().length > 0 ? text : attachmentCaption(files.map((file) => file.name));
    onSend(body, files);
    attachments.forEach(revoke);
    setAttachments([]);
    setRefusals([]);
    setText("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    if (mod && (event.key === "b" || event.key === "i")) {
      event.preventDefault();
      wrapSelection(event.currentTarget, event.key === "b" ? "**" : "_", setText);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files);
  };

  const remove = (id: string) => {
    setAttachments((current) => {
      const gone = current.find((attachment) => attachment.id === id);
      if (gone !== undefined) revoke(gone);
      return current.filter((attachment) => attachment.id !== id);
    });
  };

  return (
    <form
      onSubmit={submit}
      className="mx-3 mb-3 flex flex-col gap-2 rounded-[18px] border border-field-border bg-wash p-2.5 focus-within:border-accent/60 md:mx-4 md:mb-4"
    >
      {attachments.length === 0 ? null : (
        <ul aria-label="Files to send" className="m-0 flex list-none gap-2 overflow-x-auto p-0 pb-1 scroll-quiet">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="relative flex shrink-0 items-center gap-2 rounded-[12px] border border-line bg-panel/80 p-1.5 pe-8">
              {attachment.previewUrl === null ? (
                <span className="grid size-10 place-items-center rounded-[9px] bg-accent/25 text-[10px] font-semibold text-accent-soft">
                  {fileBadge(attachment.file.name)}
                </span>
              ) : (
                <img src={attachment.previewUrl} alt="" className="size-10 rounded-[9px] object-cover" />
              )}
              <span className="max-w-[9rem] text-xs">
                <span className="block truncate">{attachment.file.name}</span>
                <span className="block text-muted">{formatBytes(attachment.file.size)}</span>
              </span>
              <button
                type="button"
                aria-label={`Remove ${attachment.file.name}`}
                onClick={() => remove(attachment.id)}
                className="absolute top-1 right-1 grid size-6 cursor-pointer place-items-center rounded-full text-muted hover:bg-wash-hover hover:text-fg"
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <label htmlFor={textId} className="sr-only">
        Message {roomName}
      </label>
      <textarea
        ref={textRef}
        id={textId}
        rows={1}
        value={text}
        maxLength={MESSAGE_MAX}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        aria-describedby={hintId}
        placeholder="Write to the room. **bold**, _italic_, `code`"
        className="min-h-[44px] w-full resize-none border-0 bg-transparent px-1.5 py-1 text-sm leading-normal text-fg outline-none placeholder:text-faint"
      />
      {[...refusals, ...uploadErrors].map((problem) => (
        <ErrorNote key={problem}>{problem}</ErrorNote>
      ))}
      <div className="flex items-center gap-1.5">
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
        <button
          type="button"
          aria-label="Attach files"
          title="Attach files"
          onClick={() => fileRef.current?.click()}
          className="grid size-9 cursor-pointer place-items-center rounded-chip border border-line bg-wash text-fg-soft hover:bg-wash-hover hover:text-fg"
        >
          <Icon name="attach" size={18} />
        </button>
        <span id={hintId} className="text-xs text-faint">
          <span className="max-sm:hidden">Enter to send, Shift+Enter for a new line. </span>
          Up to {FILES_PER_MESSAGE} files
        </span>
        <button
          type="submit"
          aria-label="Send message"
          title="Send"
          disabled={!canSend}
          className={cx(
            "ms-auto grid size-10 cursor-pointer place-items-center rounded-[13px] transition-colors",
            canSend ? "bg-accent-strong text-on-accent hover:brightness-110" : "cursor-not-allowed bg-wash-strong text-faint",
          )}
        >
          <Icon name="send" size={18} />
        </button>
      </div>
    </form>
  );
}

function revoke(attachment: Attachment): void {
  if (attachment.previewUrl !== null) URL.revokeObjectURL(attachment.previewUrl);
}

function wrapSelection(area: HTMLTextAreaElement, mark: string, setText: (text: string) => void): void {
  const { selectionStart: start, selectionEnd: end, value } = area;
  const next = `${value.slice(0, start)}${mark}${value.slice(start, end)}${mark}${value.slice(end)}`;
  setText(next);
  requestAnimationFrame(() => area.setSelectionRange(start + mark.length, end + mark.length));
}
