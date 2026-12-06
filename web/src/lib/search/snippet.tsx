import type { ReactNode } from "react";

const START = "\u0002";
const END = "\u0003";

export type SnippetPart = { readonly kind: "text" | "mark"; readonly text: string };

type Scan = {
  readonly plain: string;
  readonly marked: string;
  readonly open: boolean;
  readonly part: SnippetPart | null;
};

/** Splits on the server's snippet markers. The characters themselves are never shown. */
export function snippetParts(snippet: string): readonly SnippetPart[] {
  const parts: SnippetPart[] = [];
  let scan: Scan = { plain: "", marked: "", open: false, part: null };
  for (const char of snippet) {
    scan = takeChar(char, scan);
    if (scan.part !== null) parts.push(scan.part);
  }
  const tail = scan.open ? markPart(scan.marked) : textPart(scan.plain);
  if (tail !== null) parts.push(tail);
  return parts;
}

/** React text nodes only. A snippet is never parsed as HTML. */
export function SnippetText({ snippet }: { readonly snippet: string }): ReactNode {
  return snippetParts(snippet).map((part, index) =>
    part.kind === "mark" ? (
      <mark key={index} className="rounded-sm bg-accent/35 text-inherit">
        {part.text}
      </mark>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  );
}

function takeChar(char: string, scan: Scan): Scan {
  if (char === START) return openMark(scan);
  if (char === END) return closeMark(scan);
  if (scan.open) return { ...scan, marked: scan.marked + char, part: null };
  return { ...scan, plain: scan.plain + char, part: null };
}

function openMark(scan: Scan): Scan {
  if (scan.open) return { ...scan, part: null };
  return { plain: "", marked: "", open: true, part: textPart(scan.plain) };
}

function closeMark(scan: Scan): Scan {
  if (!scan.open) return { ...scan, part: null };
  return { plain: "", marked: "", open: false, part: markPart(scan.marked) };
}

function textPart(text: string): SnippetPart | null {
  return text.length === 0 ? null : { kind: "text", text };
}

function markPart(text: string): SnippetPart | null {
  return text.length === 0 ? null : { kind: "mark", text };
}
