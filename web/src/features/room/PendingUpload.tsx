import { useEffect, useState, type ChangeEvent, type ReactElement } from "react";
import { reportBackground, useAccountData } from "../../app/accountData.tsx";
import type { OutboxAttachment } from "../../lib/store/db.ts";
import { fingerprintOf, sameFingerprint } from "../../lib/upload/parts.ts";
import { type UploadManager, type UploadView } from "../../lib/upload/uploadManager.ts";
import { Attachment, type AttachmentControls, type AttachmentModel, type TransferPhase } from "./Attachment.tsx";
import type { PendingSend } from "./useRoomMessages.ts";

const PROGRESS_POLL_MS = 1000;

type PendingUploadProps = {
  readonly item: PendingSend;
  readonly onRetry: (clientMessageId: string) => void;
  readonly onDiscard: (clientMessageId: string) => void;
};

type PickTarget = {
  readonly item: PendingSend;
  readonly uploads: UploadManager;
  readonly onRetry: (clientMessageId: string) => void;
  readonly onDiscard: (clientMessageId: string) => void;
  readonly setNote: (note: string) => void;
};

/** Progress, pause, resume, and cancel for each file on a pending message. */
export function PendingUpload({ item, onRetry, onDiscard }: PendingUploadProps): ReactElement {
  const views = useFileViews(item);
  const { uploads } = useAccountData();
  const [note, setNote] = useState("");
  const target: PickTarget = { item, uploads, onRetry, onDiscard, setNote };
  return (
    <ul className="m-0 flex list-none flex-col items-end gap-1.5 p-0">
      {item.files.map((file, index) => (
        <PendingFile
          key={`${file.name}:${file.size}:${file.lastModified}:${index}`}
          item={item}
          file={file}
          view={views[index]}
          note={note}
          target={target}
        />
      ))}
    </ul>
  );
}

function PendingFile({
  item,
  file,
  view,
  note,
  target,
}: {
  readonly item: PendingSend;
  readonly file: OutboxAttachment;
  readonly view: UploadView | undefined;
  readonly note: string;
  readonly target: PickTarget;
}): ReactElement {
  return (
    <li className="flex flex-col items-end gap-1">
      <Attachment model={transferModel(item, file, view)} controls={controlsFor(target, file)} />
      {view !== undefined && view.missing.length > 0 ? (
        <FileChoice names={view.missing} note={note} onChoose={(event) => pickFile(event, target)} />
      ) : null}
    </li>
  );
}

function transferModel(item: PendingSend, file: OutboxAttachment, view: UploadView | undefined): AttachmentModel {
  const sentBytes = view?.sentBytes ?? 0;
  const totalBytes = view?.totalBytes ?? file.size;
  return {
    phase: transferPhase(item, view),
    name: file.name,
    sentBytes,
    totalBytes,
    error: transferError(item),
  };
}

function transferPhase(item: PendingSend, view: UploadView | undefined): TransferPhase {
  if (item.status === "failed") return "failed";
  if (view?.paused === true) return "paused";
  return "uploading";
}

function transferError(item: PendingSend): string | null {
  if (item.status === "failed") return item.error ?? "Not sent.";
  return item.error;
}

function controlsFor(target: PickTarget, file: OutboxAttachment): AttachmentControls {
  return {
    onPause: () => {
      void target.uploads.pause(target.item.roomId, file).catch(reportBackground);
    },
    onResume: () => {
      void resumeFile(target, file).catch(reportBackground);
    },
    onRetry: () => target.onRetry(target.item.clientMessageId),
    onCancel: () => target.onDiscard(target.item.clientMessageId),
  };
}

async function resumeFile(target: PickTarget, file: OutboxAttachment): Promise<void> {
  await target.uploads.resume(target.item.roomId, file);
  target.onRetry(target.item.clientMessageId);
}

type FileChoiceProps = {
  readonly names: readonly string[];
  readonly note: string;
  readonly onChoose: (event: ChangeEvent<HTMLInputElement>) => void;
};

function FileChoice(props: FileChoiceProps): ReactElement {
  return (
    <>
      <label className="cursor-pointer font-semibold text-fg underline">
        Choose {props.names.join(", ")}
        <input type="file" className="sr-only" onChange={props.onChoose} />
      </label>
      {props.note.length > 0 ? <span role="status">{props.note}</span> : null}
    </>
  );
}

function useFileViews(item: PendingSend): readonly UploadView[] {
  const { uploads } = useAccountData();
  const { roomId, files } = item;
  const [views, setViews] = useState(() => fileViews(uploads, roomId, files));
  useEffect(() => watchUpload(uploads, roomId, files, setViews), [uploads, roomId, files]);
  return views;
}

type ViewsSetter = (views: readonly UploadView[]) => void;

function watchUpload(
  uploads: UploadManager,
  roomId: string,
  files: PendingSend["files"],
  setViews: ViewsSetter,
): () => void {
  let alive = true;
  const refresh = (): void => {
    if (alive) setViews(fileViews(uploads, roomId, files));
  };
  const unsubscribe = uploads.subscribe(refresh);
  void uploads.warm(roomId, files).then(refresh, reportBackground);
  const timer = setInterval(() => pollStored(uploads, roomId, files), PROGRESS_POLL_MS);
  return () => {
    alive = false;
    unsubscribe();
    clearInterval(timer);
  };
}

function fileViews(uploads: UploadManager, roomId: string, files: PendingSend["files"]): readonly UploadView[] {
  return files.map((file) => uploads.fileView(roomId, file));
}

function pollStored(uploads: UploadManager, roomId: string, files: PendingSend["files"]): void {
  void uploads.refreshStored(roomId, files).catch(reportBackground);
}

function pickFile(event: ChangeEvent<HTMLInputElement>, target: PickTarget): void {
  const picked = event.currentTarget.files?.[0];
  event.currentTarget.value = "";
  if (picked === undefined) return;
  const print = fingerprintOf(target.item.roomId, picked);
  const matches = target.item.files.some((file) => sameFingerprint(fingerprintOf(target.item.roomId, file), print));
  if (!matches) {
    target.setNote("Choose the original file.");
    return;
  }
  target.uploads.hold(target.item.roomId, picked);
  target.setNote("");
  target.onRetry(target.item.clientMessageId);
}
