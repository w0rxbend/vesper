import { reconnectDelay } from "../socket/backoff.ts";

/** S3 rejects every part but the last under 5 MiB. 8 MiB stays above that floor. */
export const MIN_PART_BYTES = 8 * 1024 * 1024;

/** Headroom under the 10,000 part cap, including the final short part. */
export const PART_SLOTS = 9_000;

/** How many parts go out at once. */
export const PARALLEL_PARTS = 4;

export type PartSpan = {
  readonly number: number;
  readonly start: number;
  readonly end: number;
};

export type FileFingerprint = {
  readonly roomId: string;
  readonly name: string;
  readonly size: number;
  readonly lastModified: number;
};

export type PartRetry = {
  readonly attempts: number;
  readonly wait: (delayMs: number) => Promise<void>;
  readonly retryable: (error: unknown) => boolean;
  readonly random: () => number;
};

export function partSizeBytes(objectBytes: number): number {
  return Math.max(MIN_PART_BYTES, ceilDiv(objectBytes, PART_SLOTS));
}

export function partCount(objectBytes: number, partBytes: number): number {
  if (partBytes <= 0) throw new Error("Part size must be positive.");
  const count = ceilDiv(objectBytes, partBytes);
  return count === 0 ? 1 : count;
}

export function partLength(objectBytes: number, partBytes: number, partNumber: number): number {
  const count = partCount(objectBytes, partBytes);
  if (partNumber === count) return objectBytes - partBytes * (count - 1);
  return partBytes;
}

/** Byte ranges for one file. Part numbers start at 1, matching the storage API. */
export function planParts(objectBytes: number, partBytes: number): readonly PartSpan[] {
  const spans: PartSpan[] = [];
  let start = 0;
  const count = partCount(objectBytes, partBytes);
  for (let number = 1; number <= count; number += 1) {
    const end = start + partLength(objectBytes, partBytes, number);
    spans.push({ number, start, end });
    start = end;
  }
  return spans;
}

/** A view of one part. Callers must not read the file another way. */
export function slicePart(file: Blob, span: PartSpan): Blob {
  return file.slice(span.start, span.end);
}

export function fingerprintOf(
  roomId: string,
  file: { readonly name: string; readonly size: number; readonly lastModified: number },
): FileFingerprint {
  return { roomId, name: file.name, size: file.size, lastModified: file.lastModified };
}

export function fingerprintKey(print: FileFingerprint): string {
  return JSON.stringify([print.roomId, print.name, print.size, print.lastModified]);
}

export function sameFingerprint(left: FileFingerprint, right: FileFingerprint): boolean {
  return fingerprintKey(left) === fingerprintKey(right);
}

export function sentBytes(objectBytes: number, partBytes: number, finished: readonly number[]): number {
  let sent = 0;
  for (const number of finished) sent += partLength(objectBytes, partBytes, number);
  return sent;
}

/** The server rejects an empty or non-ASCII declared type, so those become octet-stream. */
export function declaredMediaType(type: string): string {
  if (type.length === 0 || type.length > 127 || [...type].some(blockedMediaChar)) return "application/octet-stream";
  return type;
}

/** Tries `send` up to `policy.attempts` times. A refusal is not retried. Backoff is per attempt. */
export async function retryPart<T>(send: () => Promise<T>, policy: PartRetry): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await send();
    } catch (error) {
      if (!policy.retryable(error) || attempt + 1 >= policy.attempts) throw error;
      await policy.wait(reconnectDelay(attempt, policy.random));
      attempt += 1;
    }
  }
}

function blockedMediaChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return code <= 32 || code >= 127;
}

function ceilDiv(numerator: number, denominator: number): number {
  if (numerator <= 0 || denominator <= 0) return 0;
  const quotient = Math.floor(numerator / denominator);
  return numerator % denominator === 0 ? quotient : quotient + 1;
}
