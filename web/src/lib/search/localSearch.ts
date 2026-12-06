import type { SearchTerm } from "./parseQuery.ts";

export type LocalMessage = {
  readonly id: string;
  readonly authorId: string;
  readonly body: string;
  readonly createdAt: number | null;
  readonly fileNames: readonly string[];
};

export type ScanRequest = {
  readonly requestId: number;
  readonly messages: readonly LocalMessage[];
  readonly terms: readonly SearchTerm[];
  readonly authorIds: readonly string[] | null;
  readonly hasFile: boolean;
  readonly before: number | null;
  readonly after: number | null;
};

export type ScanHit = {
  readonly id: string;
  readonly snippet: string;
  readonly createdAt: number | null;
};

export type ScanResponse = {
  readonly requestId: number;
  readonly hits: readonly ScanHit[];
};

export type SearchMember = {
  readonly id: string;
  readonly handle: string;
  readonly displayName: string;
};

/** Same characters the server passes to snippet(). They are not HTML. */
const MARKER_START = "\u0002";
const MARKER_END = "\u0003";
const SNIPPET_RADIUS = 48;

type Span = { readonly token: string; readonly start: number; readonly end: number };
type Range = { readonly start: number; readonly end: number };

/** Lower case, accents removed. Matches the FTS unicode61 index the server searches. */
export function foldSearchText(raw: string): string {
  return raw.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Null when `from` is absent. Empty when no member has that handle or display name. */
export function authorIdsNamed(members: readonly SearchMember[], from: string | null): readonly string[] | null {
  if (from === null) return null;
  const needle = foldSearchText(from);
  const byHandle = members.filter((member) => foldSearchText(member.handle) === needle);
  const named = byHandle.length > 0 ? byHandle : members.filter(sameDisplayName(needle));
  return named.map((member) => member.id);
}

export function scanMessages(job: ScanRequest): readonly ScanHit[] {
  if (job.terms.length === 0) return [];
  const hits: ScanHit[] = [];
  for (const message of job.messages) {
    const hit = matchOne(message, job);
    if (hit !== null) hits.push(hit);
  }
  hits.sort(newerFirst);
  return hits;
}

export function isScanResponse(data: unknown): data is ScanResponse {
  if (!isRecord(data) || typeof data.requestId !== "number" || !Array.isArray(data.hits)) return false;
  return data.hits.every(isScanHit);
}

export function isScanRequest(data: unknown): data is ScanRequest {
  if (!isRecord(data) || typeof data.requestId !== "number" || typeof data.hasFile !== "boolean") return false;
  if (!Array.isArray(data.messages) || !Array.isArray(data.terms)) return false;
  if (!idsOk(data.authorIds) || !boundOk(data.before) || !boundOk(data.after)) return false;
  return data.messages.every(isLocalMessage) && data.terms.every(isTerm);
}

function sameDisplayName(needle: string): (member: SearchMember) => boolean {
  return (member) => foldSearchText(member.displayName) === needle;
}

function matchOne(message: LocalMessage, job: ScanRequest): ScanHit | null {
  if (!passesFilters(message, job)) return null;
  const body = fieldHit(message.body, job.terms);
  if (body !== null) return { id: message.id, snippet: body, createdAt: message.createdAt };
  for (const name of message.fileNames) {
    const named = fieldHit(name, job.terms);
    if (named !== null) return { id: message.id, snippet: named, createdAt: message.createdAt };
  }
  return null;
}

function passesFilters(message: LocalMessage, job: ScanRequest): boolean {
  if (job.authorIds !== null && !job.authorIds.includes(message.authorId)) return false;
  if (job.hasFile && message.fileNames.length === 0) return false;
  return insideWindow(message.createdAt, job.before, job.after);
}

function insideWindow(createdAt: number | null, before: number | null, after: number | null): boolean {
  if (before !== null && (createdAt === null || createdAt >= before)) return false;
  if (after !== null && (createdAt === null || createdAt <= after)) return false;
  return true;
}

function fieldHit(text: string, terms: readonly SearchTerm[]): string | null {
  const source = text.replaceAll(MARKER_START, "").replaceAll(MARKER_END, "");
  const spans = tokenSpans(source);
  if (!termsMatch(spans.map((span) => span.token), terms)) return null;
  const range = matchRange(spans, terms);
  return range === null ? source.slice(0, SNIPPET_RADIUS) : windowAround(source, range);
}

function termsMatch(tokens: readonly string[], terms: readonly SearchTerm[]): boolean {
  return terms.every((term, index) => findPhrase(tokens, partsOf(term), index === terms.length - 1) !== -1);
}

function partsOf(term: SearchTerm): readonly string[] {
  return foldSearchText(term.text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((part) => part.length > 0);
}

function findPhrase(tokens: readonly string[], parts: readonly string[], prefix: boolean): number {
  if (parts.length === 0) return -1;
  const head = parts.slice(0, -1);
  const tail = parts[parts.length - 1] ?? "";
  for (let start = 0; start + parts.length <= tokens.length; start += 1) {
    if (aligned(tokens, start, head) && tailMatches(tokens[start + head.length] ?? "", tail, prefix)) return start;
  }
  return -1;
}

function aligned(tokens: readonly string[], start: number, head: readonly string[]): boolean {
  return head.every((part, offset) => tokens[start + offset] === part);
}

function tailMatches(token: string, tail: string, prefix: boolean): boolean {
  if (tail.length === 0) return false;
  return prefix ? token.startsWith(tail) : token === tail;
}

function tokenSpans(source: string): readonly Span[] {
  const spans: Span[] = [];
  for (const match of source.matchAll(/[\p{L}\p{N}]+/gu)) {
    const text = match[0];
    if (text === undefined || match.index === undefined) continue;
    spans.push({ token: foldSearchText(text), start: match.index, end: match.index + text.length });
  }
  return spans;
}

function matchRange(spans: readonly Span[], terms: readonly SearchTerm[]): Range | null {
  const first = terms[0];
  if (first === undefined) return null;
  const parts = partsOf(first);
  const found = findPhrase(
    spans.map((span) => span.token),
    parts,
    terms.length === 1,
  );
  const opening = spans[found];
  const closing = spans[found + parts.length - 1];
  if (found < 0 || opening === undefined || closing === undefined) return null;
  return { start: opening.start, end: closing.end };
}

function windowAround(source: string, range: Range): string {
  const from = Math.max(0, range.start - SNIPPET_RADIUS);
  const to = Math.min(source.length, range.end + SNIPPET_RADIUS);
  const lead = from > 0 ? "\u2026" : "";
  const trail = to < source.length ? "\u2026" : "";
  const marked = MARKER_START + source.slice(range.start, range.end) + MARKER_END;
  return lead + source.slice(from, range.start) + marked + source.slice(range.end, to) + trail;
}

function newerFirst(left: ScanHit, right: ScanHit): number {
  const created = (right.createdAt ?? 0) - (left.createdAt ?? 0);
  if (created !== 0) return created;
  if (left.id === right.id) return 0;
  return left.id < right.id ? 1 : -1;
}

function isScanHit(hit: unknown): hit is ScanHit {
  if (!isRecord(hit) || typeof hit.id !== "string" || typeof hit.snippet !== "string") return false;
  return hit.createdAt === null || typeof hit.createdAt === "number";
}

function isLocalMessage(message: unknown): message is LocalMessage {
  if (!isRecord(message) || typeof message.id !== "string" || typeof message.authorId !== "string") return false;
  if (typeof message.body !== "string" || !Array.isArray(message.fileNames)) return false;
  if (message.createdAt !== null && typeof message.createdAt !== "number") return false;
  return message.fileNames.every((name) => typeof name === "string");
}

function isTerm(term: unknown): term is SearchTerm {
  if (!isRecord(term) || typeof term.text !== "string") return false;
  return term.kind === "word" || term.kind === "phrase";
}

function idsOk(ids: unknown): ids is readonly string[] | null {
  return ids === null || (Array.isArray(ids) && ids.every((id) => typeof id === "string"));
}

function boundOk(bound: unknown): bound is number | null {
  return bound === null || typeof bound === "number";
}

function isRecord(data: unknown): data is Record<string, unknown> {
  return typeof data === "object" && data !== null;
}
