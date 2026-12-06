import { useState, type ReactElement } from "react";
import { fileBadge, fileHref, mediaSlot, showsImageInline } from "../../lib/files.ts";
import { formatBytes } from "../../lib/format.ts";

export type ReadyFile = {
  readonly id: string;
  readonly name: string;
  readonly mediaType: string;
  readonly byteSize: number | null;
};

export type TransferPhase = "uploading" | "paused" | "failed";

export type AttachmentModel =
  | { readonly phase: "ready"; readonly file: ReadyFile }
  | {
      readonly phase: TransferPhase;
      readonly name: string;
      readonly sentBytes: number;
      readonly totalBytes: number;
      readonly error: string | null;
    };

export type AttachmentControls = {
  readonly onPause: () => void;
  readonly onResume: () => void;
  readonly onRetry: () => void;
  readonly onCancel: () => void;
};

type AttachmentProps = {
  readonly model: AttachmentModel;
  readonly controls: AttachmentControls | null;
};

const controlClass = [
  "cursor-pointer font-semibold text-fg underline",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-soft",
].join(" ");

export function Attachment({ model, controls }: AttachmentProps): ReactElement {
  if (model.phase === "ready") return <ReadyFileView file={model.file} />;
  return <TransferView model={model} controls={controls} />;
}

function ReadyFileView({ file }: { readonly file: ReadyFile }): ReactElement {
  const slot = mediaSlot(file.mediaType);
  if (slot === "video") return <VideoPlayer file={file} />;
  if (slot === "audio") return <AudioPlayer file={file} />;
  if (slot === "image" && showsImageInline(file.mediaType, file.byteSize)) return <InlineImage file={file} />;
  if (slot === "image") return <HeldImage file={file} />;
  return <DownloadCard file={file} />;
}

function VideoPlayer({ file }: { readonly file: ReadyFile }): ReactElement {
  return (
    <video controls preload="metadata" src={fileHref(file.id)} aria-label={file.name} className={playerClass}>
      {file.name}
    </video>
  );
}

function AudioPlayer({ file }: { readonly file: ReadyFile }): ReactElement {
  return (
    <audio controls preload="metadata" src={fileHref(file.id)} aria-label={file.name} className="w-full max-w-full">
      {file.name}
    </audio>
  );
}

function InlineImage({ file }: { readonly file: ReadyFile }): ReactElement {
  return (
    <a
      href={fileHref(file.id)}
      target="_blank"
      rel="noopener noreferrer"
      className="block overflow-hidden rounded-[14px] border border-line"
    >
      <img
        src={fileHref(file.id)}
        alt={file.name}
        loading="lazy"
        decoding="async"
        className="block max-h-72 max-w-full bg-wash object-contain"
      />
    </a>
  );
}

function HeldImage({ file }: { readonly file: ReadyFile }): ReactElement {
  const [open, setOpen] = useState(false);
  if (open) return <InlineImage file={file} />;
  return (
    <button type="button" onClick={() => setOpen(true)} className={cardButtonClass}>
      <FileHeading name={file.name} detail={sizeText(file.byteSize)} />
      <span className="text-xs font-semibold">Show image</span>
    </button>
  );
}

function DownloadCard({ file }: { readonly file: ReadyFile }): ReactElement {
  return (
    <a href={fileHref(file.id)} download={file.name} className={cardLinkClass}>
      <FileHeading name={file.name} detail={sizeText(file.byteSize)} />
    </a>
  );
}

type TransferModel = Exclude<AttachmentModel, { phase: "ready" }>;

function TransferView({
  model,
  controls,
}: {
  readonly model: TransferModel;
  readonly controls: AttachmentControls | null;
}): ReactElement {
  return (
    <div className="flex min-w-[16rem] max-w-full flex-col gap-1.5 rounded-[14px] bg-wash-strong px-3 py-2.5">
      <FileHeading name={model.name} detail={null} />
      <Progress model={model} />
      <TransferNotice model={model} />
      {controls === null ? null : <TransferButtons phase={model.phase} controls={controls} />}
    </div>
  );
}

function Progress({ model }: { readonly model: TransferModel }): ReactElement {
  const percent = uploadPercent(model.sentBytes, model.totalBytes);
  return (
    <span
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label={`Upload progress for ${model.name}`}
      className="text-xs text-muted"
    >
      {phaseWord(model.phase)} {formatBytes(model.sentBytes)} of {formatBytes(model.totalBytes)}
    </span>
  );
}

function TransferNotice({ model }: { readonly model: TransferModel }): ReactElement | null {
  if (model.error === null) return null;
  if (model.phase === "failed") return <span role="alert" className="text-xs text-coral-soft">{model.error}</span>;
  return <span role="status" className="text-xs text-muted">{model.error}</span>;
}

function TransferButtons({
  phase,
  controls,
}: {
  readonly phase: TransferPhase;
  readonly controls: AttachmentControls;
}): ReactElement {
  return (
    <div className="flex gap-3 text-xs">
      {phase === "uploading" ? <TextButton label="Pause" onClick={controls.onPause} /> : null}
      {phase === "paused" ? <TextButton label="Resume" onClick={controls.onResume} /> : null}
      {phase === "failed" ? <TextButton label="Retry" onClick={controls.onRetry} /> : null}
      <TextButton label={phase === "failed" ? "Discard" : "Cancel"} onClick={controls.onCancel} />
    </div>
  );
}

function TextButton({ label, onClick }: { readonly label: string; readonly onClick: () => void }): ReactElement {
  return (
    <button type="button" className={controlClass} onClick={onClick}>
      {label}
    </button>
  );
}

function FileHeading({ name, detail }: { readonly name: string; readonly detail: string | null }): ReactElement {
  return (
    <span className="flex min-w-0 items-center gap-2.5 text-start">
      <span
        className={
          "grid size-9 shrink-0 place-items-center rounded-[10px] " +
          "bg-accent/25 text-[11px] font-semibold text-accent-soft"
        }
      >
        {fileBadge(name)}
      </span>
      <span className="min-w-0 text-[13px] text-fg">
        <span className="block truncate">{name}</span>
        {detail === null ? null : <span className="block text-xs text-muted">{detail}</span>}
      </span>
    </span>
  );
}

function sizeText(byteSize: number | null): string | null {
  return byteSize === null ? null : formatBytes(byteSize);
}

function phaseWord(phase: TransferPhase): string {
  if (phase === "paused") return "Paused";
  if (phase === "failed") return "Not sent";
  return "Uploading";
}

function uploadPercent(sentBytes: number, totalBytes: number): number {
  if (totalBytes <= 0) return 0;
  return Math.min(100, Math.floor((sentBytes / totalBytes) * 100));
}

const playerClass = "block max-h-72 max-w-full rounded-[14px] bg-wash";
const cardButtonClass = [
  "flex w-full cursor-pointer flex-col items-start gap-1 rounded-[14px] bg-wash-strong px-3 py-2.5 text-fg",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-soft",
].join(" ");
const cardLinkClass = [
  "flex items-center gap-2.5 rounded-[14px] bg-wash-strong px-3 py-2.5 text-fg no-underline",
  "hover:bg-wash-hover hover:text-fg",
].join(" ");
