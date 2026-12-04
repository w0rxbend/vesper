// A small markdown subset for the room log: bold, italic, strike, inline and fenced code,
// links, and lists. The output is a tree of plain data that a React component renders,
// so no message text ever becomes HTML.

export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong" | "em" | "strike"; readonly children: readonly Inline[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly href: string; readonly children: readonly Inline[] }
  | { readonly kind: "break" };

export type Block =
  | { readonly kind: "paragraph"; readonly children: readonly Inline[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly (readonly Inline[])[] }
  | { readonly kind: "codeBlock"; readonly text: string };

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const MAX_DEPTH = 6;
const ESCAPABLE = new Set(["\\", "`", "*", "_", "~", "[", "]", "(", ")", "#", "-"]);
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*\d{1,3}[.)]\s+(.*)$/;
const FENCE = /^\s*```/;
const AUTOLINK = /^(?:https?:\/\/|mailto:)[^\s<>"]+/;
const TRAILING_PUNCTUATION = /[.,;:!?'")\]]+$/;

/** Returns a normalised href when the link is http, https, or mailto; otherwise null. */
export function safeHref(raw: string): string | null {
  const candidate = raw.trim();
  if (candidate.length === 0 || candidate.length > 2048 || !URL.canParse(candidate)) return null;
  const url = new URL(candidate);
  return ALLOWED_PROTOCOLS.has(url.protocol) ? url.href : null;
}

export function parseMarkdown(source: string): readonly Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) {
      index += 1;
    } else if (FENCE.test(line)) {
      index = readFence(lines, index, blocks);
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      index = readList(lines, index, blocks);
    } else {
      index = readParagraph(lines, index, blocks);
    }
  }
  return blocks;
}

function readFence(lines: readonly string[], start: number, blocks: Block[]): number {
  const body: string[] = [];
  let index = start + 1;
  while (index < lines.length && !FENCE.test(lines[index] ?? "")) {
    body.push(lines[index] ?? "");
    index += 1;
  }
  blocks.push({ kind: "codeBlock", text: body.join("\n") });
  return index + 1;
}

function readList(lines: readonly string[], start: number, blocks: Block[]): number {
  const ordered = NUMBERED.test(lines[start] ?? "");
  const pattern = ordered ? NUMBERED : BULLET;
  const items: Inline[][] = [];
  let index = start;
  while (index < lines.length) {
    const match = pattern.exec(lines[index] ?? "");
    if (match === null) break;
    items.push(parseInline(match[1] ?? "", 0));
    index += 1;
  }
  blocks.push({ kind: "list", ordered, items });
  return index;
}

function readParagraph(lines: readonly string[], start: number, blocks: Block[]): number {
  const children: Inline[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0 || FENCE.test(line) || BULLET.test(line) || NUMBERED.test(line)) break;
    if (children.length > 0) children.push({ kind: "break" });
    children.push(...parseInline(line, 0));
    index += 1;
  }
  blocks.push({ kind: "paragraph", children });
  return index;
}

/**
 * Inline scanner. Each delimiter remembers when it has no closer left in this segment,
 * so a line full of unmatched `*` stays linear instead of rescanning for every opener.
 */
export function parseInline(text: string, depth: number): Inline[] {
  if (depth >= MAX_DEPTH) return text.length > 0 ? [{ kind: "text", text }] : [];
  const scanner = new InlineScanner(text, depth);
  return scanner.run();
}

class InlineScanner {
  private readonly text: string;
  private readonly depth: number;
  private readonly nodes: Inline[] = [];
  private readonly exhausted = new Set<string>();
  private buffer = "";
  private index = 0;

  constructor(text: string, depth: number) {
    this.text = text;
    this.depth = depth;
  }

  run(): Inline[] {
    while (this.index < this.text.length) {
      if (!this.tryToken()) {
        this.buffer += this.text[this.index] ?? "";
        this.index += 1;
      }
    }
    this.flush();
    return this.nodes;
  }

  private tryToken(): boolean {
    const char = this.text[this.index];
    switch (char) {
      case "\\":
        return this.tryEscape();
      case "`":
        return this.tryCode();
      case "*":
        return this.tryWrapped("**", "strong") || this.tryWrapped("*", "em");
      case "_":
        return this.tryWrapped("__", "strong") || this.tryWrapped("_", "em");
      case "~":
        return this.tryWrapped("~~", "strike");
      case "[":
        return this.tryLink();
      case "h":
      case "m":
        return this.tryAutolink();
      default:
        return false;
    }
  }

  private tryEscape(): boolean {
    const next = this.text[this.index + 1];
    if (next === undefined || !ESCAPABLE.has(next)) return false;
    this.buffer += next;
    this.index += 2;
    return true;
  }

  private tryCode(): boolean {
    const close = this.findCloser("`", this.index + 1);
    if (close === -1 || close === this.index + 1) return false;
    this.push({ kind: "code", text: this.text.slice(this.index + 1, close) });
    this.index = close + 1;
    return true;
  }

  private tryWrapped(delimiter: string, kind: "strong" | "em" | "strike"): boolean {
    if (!this.text.startsWith(delimiter, this.index)) return false;
    const wordy = delimiter.startsWith("_");
    if (wordy && isWordChar(this.text[this.index - 1])) return false;
    const contentStart = this.index + delimiter.length;
    if (isSpace(this.text[contentStart])) return false;
    const close = this.findWrapCloser(delimiter, contentStart, wordy);
    if (close === -1) return false;
    const inner = this.text.slice(contentStart, close);
    this.push({ kind, children: parseInline(inner, this.depth + 1) });
    this.index = close + delimiter.length;
    return true;
  }

  private tryLink(): boolean {
    const labelEnd = this.findCloser("](", this.index + 1);
    if (labelEnd === -1) return false;
    const hrefEnd = this.text.indexOf(")", labelEnd + 2);
    if (hrefEnd === -1) return false;
    const href = safeHref(this.text.slice(labelEnd + 2, hrefEnd));
    const label = this.text.slice(this.index + 1, labelEnd);
    if (href === null || label.length === 0) return false;
    this.push({ kind: "link", href, children: parseInline(label, this.depth + 1) });
    this.index = hrefEnd + 1;
    return true;
  }

  private tryAutolink(): boolean {
    const previous = this.text[this.index - 1];
    if (previous !== undefined && !isSpace(previous) && previous !== "(") return false;
    const match = AUTOLINK.exec(this.text.slice(this.index, this.index + 2048));
    if (match === null) return false;
    const raw = match[0].replace(TRAILING_PUNCTUATION, "");
    const href = safeHref(raw);
    if (href === null) return false;
    this.push({ kind: "link", href, children: [{ kind: "text", text: raw }] });
    this.index += raw.length;
    return true;
  }

  /** First valid closer at or after `from`: not preceded by a space, and for `_` not followed by a word character. */
  private findWrapCloser(delimiter: string, from: number, wordy: boolean): number {
    let at = this.findCloser(delimiter, from + 1);
    while (at !== -1) {
      const before = this.text[at - 1];
      const after = this.text[at + delimiter.length];
      if (!isSpace(before) && !(wordy && isWordChar(after))) return at;
      at = this.findCloser(delimiter, at + 1);
    }
    this.exhausted.add(delimiter);
    return -1;
  }

  private findCloser(delimiter: string, from: number): number {
    if (this.exhausted.has(delimiter)) return -1;
    const at = this.text.indexOf(delimiter, from);
    if (at === -1) this.exhausted.add(delimiter);
    return at;
  }

  private push(node: Inline): void {
    this.flush();
    this.nodes.push(node);
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    this.nodes.push({ kind: "text", text: this.buffer });
    this.buffer = "";
  }
}

function isSpace(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}
