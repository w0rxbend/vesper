// Attachment rules from docs/adr/0003. The server sniffs and refuses on its own;
// the browser check only tells the person before a 25 MB upload goes nowhere.

export const FILE_LIMIT_BYTES = 25 * 1024 * 1024;
export const FILES_PER_MESSAGE = 10;

const PREVIEW_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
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

/** Why a picked file cannot be attached, or null when it may be uploaded. */
export function attachRefusal(file: { readonly name: string; readonly size: number; readonly type: string }): string | null {
  if (file.size > FILE_LIMIT_BYTES) return `${file.name} is over 25 MB.`;
  if (file.size === 0) return `${file.name} is empty.`;
  if (BLOCKED_EXTENSIONS.has(extensionOf(file.name)) || BLOCKED_TYPES.has(file.type)) {
    return `${file.name} is a type Vesper does not store (web pages, SVG, and programs are refused).`;
  }
  return null;
}

/** Images the log may show inline. Anything else is a download link. */
export function isPreviewable(mediaType: string): boolean {
  return PREVIEW_TYPES.has(mediaType);
}

export function fileHref(fileId: string): string {
  return `/api/files/${encodeURIComponent(fileId)}`;
}

export function fileBadge(name: string): string {
  const extension = extensionOf(name);
  return extension.length > 0 ? extension.slice(0, 4).toUpperCase() : "FILE";
}
