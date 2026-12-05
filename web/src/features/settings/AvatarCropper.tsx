import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";

/** The square the person frames, on screen. */
const VIEW = 256;
/** The uploaded picture's side; avatars show at most at 150 px, so 512 covers 3x screens. */
const OUTPUT = 512;
const MAX_ZOOM = 4;
const KEY_STEP = 8;

type Framing = { readonly zoom: number; readonly x: number; readonly y: number };

/** Keeps the image covering the whole square: no empty corners at any zoom or offset. */
function clampFraming(framing: Framing, width: number, height: number): Framing {
  const base = VIEW / Math.min(width, height);
  const scale = base * framing.zoom;
  const maxX = Math.max(0, (width * scale - VIEW) / 2);
  const maxY = Math.max(0, (height * scale - VIEW) / 2);
  return { zoom: framing.zoom, x: Math.max(-maxX, Math.min(maxX, framing.x)), y: Math.max(-maxY, Math.min(maxY, framing.y)) };
}

/** Draws the framed square into a canvas and encodes it (WebP where supported, PNG otherwise). */
async function renderSquare(image: HTMLImageElement, framing: Framing): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = OUTPUT;
  canvas.height = OUTPUT;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("This browser cannot draw the picture.");
  const ratio = OUTPUT / VIEW;
  const scale = (VIEW / Math.min(image.naturalWidth, image.naturalHeight)) * framing.zoom * ratio;
  const drawnWidth = image.naturalWidth * scale;
  const drawnHeight = image.naturalHeight * scale;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (OUTPUT - drawnWidth) / 2 + framing.x * ratio, (OUTPUT - drawnHeight) / 2 + framing.y * ratio, drawnWidth, drawnHeight);
  const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  const webp = await encode("image/webp");
  if (webp !== null && webp.type === "image/webp") return webp;
  const png = await encode("image/png");
  if (png === null) throw new Error("The picture could not be encoded.");
  return png;
}

type AvatarCropperProps = {
  readonly file: File | null;
  readonly onCancel: () => void;
  readonly onCropped: (image: Blob) => Promise<void>;
};

/**
 * Frames an uploaded picture as a square: drag (or use the arrow keys) to move, the slider to
 * zoom. Only the square is uploaded, re-encoded by the canvas, so no metadata of the original
 * file (such as location) leaves the device.
 */
export function AvatarCropper({ file, onCancel, onCropped }: AvatarCropperProps) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [framing, setFraming] = useState<Framing>({ zoom: 1, x: 0, y: 0 });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; start: Framing } | null>(null);
  const zoomId = useId();
  const helpId = useId();

  useEffect(() => {
    if (file === null) return;
    const objectUrl = URL.createObjectURL(file);
    const element = new Image();
    element.onload = () => {
      setImage(element);
      setFraming({ zoom: 1, x: 0, y: 0 });
    };
    element.onerror = () => setError("That file is not a picture this browser can read. Use a PNG, JPEG, or WebP image.");
    element.src = objectUrl;
    setUrl(objectUrl);
    setError(null);
    return () => {
      URL.revokeObjectURL(objectUrl);
      setImage(null);
      setUrl(null);
    };
  }, [file]);

  const reframe = (next: Framing) => {
    if (image !== null) setFraming(clampFraming(next, image.naturalWidth, image.naturalHeight));
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, start: framing };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (current === null || current.id !== event.pointerId) return;
    reframe({ ...current.start, x: current.start.x + event.clientX - current.x, y: current.start.y + event.clientY - current.y });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, [number, number]> = { ArrowLeft: [-KEY_STEP, 0], ArrowRight: [KEY_STEP, 0], ArrowUp: [0, -KEY_STEP], ArrowDown: [0, KEY_STEP] };
    const move = moves[event.key];
    if (move !== undefined) {
      event.preventDefault();
      reframe({ ...framing, x: framing.x + move[0], y: framing.y + move[1] });
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      reframe({ ...framing, zoom: Math.max(1, Math.min(MAX_ZOOM, framing.zoom + (event.key === "-" ? -0.1 : 0.1))) });
    }
  };

  const save = async () => {
    if (image === null) return;
    setSaving(true);
    setError(null);
    try {
      await onCropped(await renderSquare(image, framing));
    } catch (caught) {
      if (!(caught instanceof Error)) throw caught;
      setError(caught.message);
    } finally {
      setSaving(false);
    }
  };

  const scale = image === null ? 1 : (VIEW / Math.min(image.naturalWidth, image.naturalHeight)) * framing.zoom;
  return (
    <Dialog open={file !== null} title="Frame your picture" description="Drag to move it, use the slider to zoom. Only the square is saved." onClose={onCancel} locked={saving}>
      <div className="flex flex-col items-center gap-4">
        <div
          role="group"
          aria-label="Picture framing area. Use the arrow keys to move the picture, plus and minus to zoom."
          aria-describedby={helpId}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onKeyDown={onKeyDown}
          className="relative cursor-grab touch-none overflow-hidden rounded-full border-2 border-accent bg-wash active:cursor-grabbing"
          style={{ width: VIEW, height: VIEW }}
        >
          {url === null || image === null ? null : (
            <img
              src={url}
              alt=""
              draggable={false}
              className="pointer-events-none absolute top-1/2 left-1/2 max-w-none select-none"
              style={{
                width: image.naturalWidth * scale,
                height: image.naturalHeight * scale,
                transform: `translate(calc(-50% + ${framing.x}px), calc(-50% + ${framing.y}px))`,
              }}
            />
          )}
        </div>
        <p id={helpId} className="sr-only">
          The saved picture is the square around the circle.
        </p>
        <div className="flex w-full max-w-[256px] flex-col gap-1.5">
          <label htmlFor={zoomId} className="text-sm font-medium text-fg">
            Zoom
          </label>
          <input
            id={zoomId}
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.05}
            value={framing.zoom}
            aria-valuetext={`${Math.round(framing.zoom * 100)}%`}
            onChange={(event) => reframe({ ...framing, zoom: Number(event.target.value) })}
            className="h-6 w-full cursor-pointer accent-[var(--color-accent-strong)]"
          />
        </div>
        {error === null ? null : <ErrorNote className="w-full">{error}</ErrorNote>}
        <div className="flex w-full justify-end gap-3">
          <Button tone="quiet" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button tone="primary" busy={saving} disabled={image === null} onClick={() => void save()}>
            Save picture
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
