/**
 * Contiguous message ids for one room, oldest first, in the order the server returned.
 * Two blocks merge when a page shares an id with both. Eviction only shortens a block
 * from its oldest end, so a hole is never treated as one log.
 */
export type HistoryBlock = {
  readonly ids: readonly string[];
  readonly reachedStart: boolean;
  readonly reachedEnd: boolean;
};

type Edge = { readonly ids: readonly string[]; readonly block: HistoryBlock };

export function mergeSpan(blocks: readonly HistoryBlock[], span: HistoryBlock): readonly HistoryBlock[] {
  const known = new Set(span.ids);
  const overlapping = blocks.filter((block) => block.ids.some((id) => known.has(id)));
  const rest = blocks.filter((block) => !overlapping.includes(block));
  if (overlapping.length === 0) return [...rest, span];
  const prefix = prefixEdge(overlapping, span.ids);
  const suffix = suffixEdge(overlapping, span.ids);
  const ids = stitch([prefix?.ids ?? [], span.ids, suffix?.ids ?? []]);
  const block = { ids, reachedStart: mergedStart(prefix, span, overlapping), reachedEnd: mergedEnd(suffix, span) };
  return [...rest, block];
}

/** A server deletion removes the id and leaves the block in one piece. */
export function closeDeletions(blocks: readonly HistoryBlock[], deleted: ReadonlySet<string>): readonly HistoryBlock[] {
  if (deleted.size === 0) return blocks;
  return blocks.flatMap((block) => {
    const ids = block.ids.filter((id) => !deleted.has(id));
    if (ids.length === 0) return [];
    return [{ ids, reachedStart: block.reachedStart, reachedEnd: block.reachedEnd }];
  });
}

export function tailBlock(blocks: readonly HistoryBlock[], syncedThrough: string | null): HistoryBlock | undefined {
  if (syncedThrough === null) return undefined;
  return blocks.find((block) => block.ids.includes(syncedThrough));
}

export function isSealed(block: HistoryBlock, messageId: string, syncedThrough: string | null): boolean {
  if (block.ids.at(-1) !== messageId) return false;
  return block.reachedEnd || messageId === syncedThrough;
}

/** Oldest id to drop. The live tail goes first, and ids in `protectedIds` wait until nothing else is left. */
export function evictionId(
  blocks: readonly HistoryBlock[],
  syncedThrough: string | null,
  protectedIds: ReadonlySet<string>,
): string | null {
  const tail = tailBlock(blocks, syncedThrough);
  const fromTail = tail === undefined ? null : unprotectedOldest(tail, protectedIds);
  if (fromTail !== null) return fromTail;
  for (const block of blocks) {
    if (block === tail) continue;
    const id = unprotectedOldest(block, protectedIds);
    if (id !== null) return id;
  }
  const guarded = blocks.find((block) => block.ids.some((id) => protectedIds.has(id)));
  return (guarded ?? tail ?? blocks[0])?.ids[0] ?? null;
}

/** Drops `messageId` when it is the oldest id of its block, and that block no longer reached the start. */
export function evictOldest(blocks: readonly HistoryBlock[], messageId: string): readonly HistoryBlock[] {
  return blocks.flatMap((block) => {
    if (block.ids[0] !== messageId) return [block];
    const ids = block.ids.slice(1);
    if (ids.length === 0) return [];
    return [{ ids, reachedStart: false, reachedEnd: block.reachedEnd }];
  });
}

export function sliceNewest(ids: readonly string[], limit: number): readonly string[] {
  return ids.slice(-limit).reverse();
}

export function sliceAround(ids: readonly string[], messageId: string, radius: number): readonly string[] | null {
  const index = ids.indexOf(messageId);
  if (index < 0) return null;
  const start = Math.max(0, index - radius);
  const end = Math.min(ids.length, index + radius + 1);
  return ids.slice(start, end).reverse();
}

export function sliceOlder(ids: readonly string[], messageId: string, limit: number): readonly string[] | null {
  const index = ids.indexOf(messageId);
  if (index < 0) return null;
  return ids.slice(Math.max(0, index - limit), index).reverse();
}

export function sliceNewer(ids: readonly string[], messageId: string, limit: number): readonly string[] | null {
  const index = ids.indexOf(messageId);
  if (index < 0) return null;
  return ids.slice(index + 1, index + 1 + limit).reverse();
}

export function sliceDownTo(ids: readonly string[], messageId: string): readonly string[] | null {
  const index = ids.indexOf(messageId);
  if (index < 0) return null;
  return ids.slice(index).reverse();
}

function prefixEdge(blocks: readonly HistoryBlock[], span: readonly string[]): Edge | null {
  const at = new Map(span.map((id, index) => [id, index]));
  let best: { readonly edge: Edge; readonly at: number } | null = null;
  for (const block of blocks) {
    const cut = block.ids.findIndex((id) => at.has(id));
    const oldest = block.ids[cut];
    if (cut < 0 || oldest === undefined) continue;
    const pos = at.get(oldest) ?? 0;
    if (best === null || pos < best.at) best = { edge: { ids: block.ids.slice(0, cut), block }, at: pos };
  }
  return best?.edge ?? null;
}

function suffixEdge(blocks: readonly HistoryBlock[], span: readonly string[]): Edge | null {
  const at = new Map(span.map((id, index) => [id, index]));
  let best: { readonly edge: Edge; readonly at: number } | null = null;
  for (const block of blocks) {
    const cut = lastShared(block.ids, at);
    const id = block.ids[cut];
    if (cut < 0 || id === undefined) continue;
    const pos = at.get(id) ?? 0;
    if (best === null || pos > best.at) best = { edge: { ids: block.ids.slice(cut + 1), block }, at: pos };
  }
  return best?.edge ?? null;
}

function lastShared(ids: readonly string[], at: ReadonlyMap<string, number>): number {
  let cut = -1;
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    if (id !== undefined && at.has(id)) cut = index;
  }
  return cut;
}

function stitch(parts: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of parts) {
    for (const id of part) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function mergedStart(prefix: Edge | null, span: HistoryBlock, overlapping: readonly HistoryBlock[]): boolean {
  if (prefix !== null && prefix.ids.length > 0) return prefix.block.reachedStart;
  if (span.reachedStart) return true;
  return overlapping.some((block) => {
    const oldest = block.ids[0];
    return oldest !== undefined && span.ids.includes(oldest) && block.reachedStart;
  });
}

function mergedEnd(suffix: Edge | null, span: HistoryBlock): boolean {
  if (suffix !== null && suffix.ids.length > 0) return suffix.block.reachedEnd;
  return span.reachedEnd;
}

function unprotectedOldest(block: HistoryBlock, protectedIds: ReadonlySet<string>): string | null {
  const oldest = block.ids[0];
  if (oldest === undefined || protectedIds.has(oldest)) return null;
  return oldest;
}
