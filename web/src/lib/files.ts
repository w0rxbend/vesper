// Attachment rules from docs/adr/0003, except the retired 25 MB cap. Large files upload in
// parts. The server still sniffs bytes and refuses HTML, SVG, and executables.

export const FILES_PER_MESSAGE = 10;

const PREVIEW_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);
const AUDIO_TYPES = new Set(["audio/mpeg", "audio/ogg", "audio/mp4"]);

/** Images this size or smaller load in the log. A larger image stays a card until the reader opens it. */
export const INLINE_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const BLOCKED_TYPES = new Set(["text/html", "image/svg+xml", "application/javascript", "text/javascript"]);
const BLOCKED_EXTENSIONS = new Set([
  // Keep in step with Blocked in server/src/com/worxbend/vesper/file/FileName.scala.
  "html", "htm", "xhtml", "xht", "svg", "svgz", "js", "mjs",
  "exe", "dll", "bat", "cmd", "com", "msi", "msix", "scr", "hta", "lnk",
  "ps1", "vbs", "sh", "jar", "apk", "dmg", "appimage",
]);

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

type PickedFile = { readonly name: string; readonly size: number; readonly type: string };

/** Why a picked file cannot be attached, or null when it may be uploaded. */
export function attachRefusal(file: PickedFile): string | null {
  if (file.size === 0) return `${file.name} is empty.`;
  if (BLOCKED_EXTENSIONS.has(extensionOf(file.name)) || BLOCKED_TYPES.has(file.type)) {
    return `${file.name} is a type Vesper does not store (web pages, SVG, and programs are refused).`;
  }
  return null;
}

/** Images the composer may show from a local blob. Anything else is a badge. */
export function isPreviewable(mediaType: string): boolean {
  return PREVIEW_TYPES.has(mediaType);
}

export type MediaSlot = "image" | "video" | "audio" | "file";

/** How the log should present a stored type. Parameters after `;` are ignored. */
export function mediaSlot(mediaType: string): MediaSlot {
  const bare = bareType(mediaType);
  if (PREVIEW_TYPES.has(bare)) return "image";
  if (VIDEO_TYPES.has(bare)) return "video";
  if (AUDIO_TYPES.has(bare)) return "audio";
  return "file";
}

/** True when the log may fetch this image before the reader asks. An unknown size stays a card. */
export function showsImageInline(mediaType: string, byteSize: number | null): boolean {
  return mediaSlot(mediaType) === "image" && byteSize !== null && byteSize <= INLINE_IMAGE_MAX_BYTES;
}

function bareType(mediaType: string): string {
  const semi = mediaType.indexOf(";");
  const raw = semi < 0 ? mediaType : mediaType.slice(0, semi);
  return raw.trim().toLowerCase();
}

export function fileHref(fileId: string): string {
  return `/api/files/${encodeURIComponent(fileId)}`;
}

export function fileBadge(name: string): string {
  const extension = extensionOf(name);
  return extension.length > 0 ? extension.slice(0, 4).toUpperCase() : "FILE";
}
