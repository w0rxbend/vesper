/**
 * The page to open after sign-in, from `?next=`. Only same-origin paths are followed:
 * an absolute URL, a protocol-relative `//host`, or a backslash trick falls back to home.
 */
export function safeNext(search: string): string {
  const next = new URLSearchParams(search).get("next");
  if (next === null || next.length > 512) return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  const resolved = new URL(next, "https://vesper.invalid");
  if (resolved.origin !== "https://vesper.invalid") return "/";
  return `${resolved.pathname}${resolved.search}`;
}
