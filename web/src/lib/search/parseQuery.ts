/** Shared by room search and global search. The server builds the FTS expression; this only splits words. */

export type SearchTerm =
  | { readonly kind: "word"; readonly text: string }
  | { readonly kind: "phrase"; readonly text: string };

export type ParsedSearch = {
  readonly terms: readonly SearchTerm[];
  /** Words and quoted phrases, filters removed, ready for the server `q` parameter. */
  readonly text: string;
  readonly from: string | null;
  readonly hasFile: boolean;
  /** Exclusive upper bound. A date-only value is UTC midnight at the start of that day. */
  readonly before: number | null;
  /** Exclusive lower bound. A date-only value is UTC midnight at the start of that day. */
  readonly after: number | null;
  readonly dateError: boolean;
};

export type MessageSearch = {
  readonly q: string;
  readonly roomId: string | null;
  readonly authorId: string | null;
  readonly hasFile: boolean;
  readonly before: number | null;
  readonly after: number | null;
  readonly sort: "relevance" | "recent";
  readonly offset: number;
};

const MIN_QUERY_CHARS = 2;
const MAX_QUERY_CHARS = 200;
const MAX_TERMS = 10;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const FILTER = /^(from|has|before|after):(.*)$/i;
const FILTER_PREFIX = /^(from|has|before|after):$/i;

type Token = SearchTerm | { readonly kind: "filter"; readonly name: string; readonly value: string };
type Step = { readonly token: Token | null; readonly index: number };

export function parseSearchQuery(raw: string): ParsedSearch {
  return finish(readTokens(raw));
}

/** Null when the server would reject `q` or a date filter. */
export function searchableText(parsed: ParsedSearch): string | null {
  if (parsed.dateError || parsed.terms.length > MAX_TERMS) return null;
  if (parsed.text.length < MIN_QUERY_CHARS || parsed.text.length > MAX_QUERY_CHARS) return null;
  return parsed.text;
}

/**
 * One author id for the server. Null when `from` names nobody or more than one person:
 * the server takes a single author, and a guess would search the wrong people.
 */
export function messageSearchOf(
  roomId: string | null,
  parsed: ParsedSearch,
  authorId: string | null,
): MessageSearch | null {
  const text = searchableText(parsed);
  if (text === null || (parsed.from !== null && authorId === null)) return null;
  return {
    q: text,
    roomId,
    authorId,
    hasFile: parsed.hasFile,
    before: parsed.before,
    after: parsed.after,
    sort: "recent",
    offset: 0,
  };
}

function readTokens(raw: string): readonly Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < raw.length) {
    index = skipSpace(raw, index);
    if (index >= raw.length) break;
    const step = raw[index] === '"' ? readPhrase(raw, index) : readBare(raw, index);
    if (step.token !== null) tokens.push(step.token);
    index = step.index;
  }
  return tokens;
}

function readPhrase(raw: string, index: number): Step {
  const end = raw.indexOf('"', index + 1);
  const close = end === -1 ? raw.length : end;
  const text = collapse(raw.slice(index + 1, close));
  const token = text.length === 0 ? null : { kind: "phrase" as const, text };
  return { token, index: Math.min(close + 1, raw.length) };
}

function readBare(raw: string, index: number): Step {
  const space = findSpace(raw, index);
  const quoted = raw.indexOf('"', index);
  if (quoted !== -1 && quoted < space && FILTER_PREFIX.test(raw.slice(index, quoted))) {
    return readFilterPhrase(raw, index, quoted);
  }
  return readWord(raw.slice(index, space), space);
}

function readFilterPhrase(raw: string, index: number, quoted: number): Step {
  const phrase = readPhrase(raw, quoted);
  const value = phrase.token?.kind === "phrase" ? phrase.token.text : "";
  return { token: { kind: "filter", name: raw.slice(index, quoted - 1), value }, index: phrase.index };
}

function readWord(text: string, index: number): Step {
  const filter = FILTER.exec(text);
  const name = filter?.[1];
  if (filter === null || name === undefined) return { token: { kind: "word", text }, index };
  return { token: { kind: "filter", name, value: filter[2] ?? "" }, index };
}

type Draft = {
  terms: SearchTerm[];
  from: string | null;
  hasFile: boolean;
  before: number | null;
  after: number | null;
  dateError: boolean;
};

function finish(tokens: readonly Token[]): ParsedSearch {
  const draft: Draft = { terms: [], from: null, hasFile: false, before: null, after: null, dateError: false };
  for (const token of tokens) applyToken(draft, token);
  return {
    terms: draft.terms,
    text: draft.terms.map(renderTerm).join(" "),
    from: draft.from,
    hasFile: draft.hasFile,
    before: draft.before,
    after: draft.after,
    dateError: draft.dateError,
  };
}

function applyToken(draft: Draft, token: Token): void {
  if (token.kind === "filter") applyFilter(draft, token.name, token.value);
  else draft.terms.push(token);
}

function applyFilter(draft: Draft, name: string, value: string): void {
  const key = name.toLowerCase();
  if (key === "has") applyHas(draft, name, value);
  else if (key === "from") applyFrom(draft, value);
  else applyDate(draft, key, value);
}

function applyHas(draft: Draft, name: string, value: string): void {
  if (value.toLowerCase() === "file") draft.hasFile = true;
  else draft.terms.push({ kind: "word", text: `${name}:${value}` });
}

function applyFrom(draft: Draft, value: string): void {
  const named = value.replace(/^@/, "").trim();
  if (named.length > 0) draft.from = named;
}

function applyDate(draft: Draft, key: string, value: string): void {
  const millis = dateMillis(value);
  if (millis === null) {
    draft.dateError = true;
    return;
  }
  if (key === "before") draft.before = millis;
  else draft.after = millis;
}

function dateMillis(value: string): number | null {
  const day = DATE_ONLY.exec(value);
  if (day !== null) return utcDay(day);
  if (!INSTANT.test(value)) return null;
  const millis = Date.parse(value);
  return Number.isNaN(millis) ? null : millis;
}

/** Rejects a calendar day that does not exist, which Date.UTC would roll into the next month. */
function utcDay(match: RegExpExecArray): number | null {
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const millis = Date.UTC(year, month - 1, day);
  const check = new Date(millis);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return millis;
}

function renderTerm(term: SearchTerm): string {
  if (term.kind === "word") return term.text;
  return `"${term.text.replaceAll('"', "")}"`;
}

function collapse(raw: string): string {
  return raw.trim().replaceAll(/\s+/g, " ");
}

function skipSpace(raw: string, index: number): number {
  let cursor = index;
  while (cursor < raw.length && isSpace(raw[cursor] ?? "")) cursor += 1;
  return cursor;
}

function findSpace(raw: string, index: number): number {
  let cursor = index;
  while (cursor < raw.length && !isSpace(raw[cursor] ?? "")) cursor += 1;
  return cursor;
}

function isSpace(char: string): boolean {
  return char !== "" && char.trim().length === 0;
}
