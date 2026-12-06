import { describe, expect, it } from "vitest";
import { ApiError, NETWORK_ERROR } from "../api/http.ts";
import { reconnectDelay } from "../socket/backoff.ts";
import {
  MIN_PART_BYTES,
  PARALLEL_PARTS,
  fingerprintKey,
  fingerprintOf,
  partCount,
  partLength,
  partSizeBytes,
  planParts,
  retryPart,
  sameFingerprint,
  slicePart,
} from "./parts.ts";

const GIBIBYTE = 1024 * 1024 * 1024;
const ROOM = "00000000-0000-4000-8000-0000000000aa";

describe("part planning", () => {
  it("keeps a small file in one part of at least 8 MiB", () => {
    expect(partSizeBytes(1)).toBe(MIN_PART_BYTES);
    expect(partCount(1, partSizeBytes(1))).toBe(1);
    expect(planParts(1, partSizeBytes(1))).toEqual([{ number: 1, start: 0, end: 1 }]);
  });

  it("splits a file that is one byte over a part, and the last part is the remainder", () => {
    const size = MIN_PART_BYTES + 1;
    const spans = planParts(size, partSizeBytes(size));

    expect(spans).toEqual([
      { number: 1, start: 0, end: MIN_PART_BYTES },
      { number: 2, start: MIN_PART_BYTES, end: size },
    ]);
    expect(partLength(size, MIN_PART_BYTES, 2)).toBe(1);
  });

  it("plans 26 MiB as four parts and a 10 GiB file as 8 MiB parts", () => {
    const twentySix = 26 * 1024 * 1024;
    expect(planParts(twentySix, partSizeBytes(twentySix))).toHaveLength(4);

    const tenGib = 10 * GIBIBYTE;
    const partBytes = partSizeBytes(tenGib);
    const spans = planParts(tenGib, partBytes);
    const last = spans[spans.length - 1];

    expect(partBytes).toBe(MIN_PART_BYTES);
    expect(spans[0]).toEqual({ number: 1, start: 0, end: MIN_PART_BYTES });
    expect(last?.end).toBe(tenGib);
    expect((last?.end ?? 0) - (last?.start ?? 0)).toBeLessThanOrEqual(MIN_PART_BYTES);
    expect(spans).toHaveLength(Math.ceil(tenGib / MIN_PART_BYTES));
  });

  it("slices one part and does not read the file", () => {
    const file = new SealedBlob(["abcdefghij"]);
    const [first, second] = planParts(file.size, 4);

    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(slicePart(file, first ?? { number: 1, start: 0, end: 0 }).size).toBe(4);
    expect(slicePart(file, second ?? { number: 2, start: 0, end: 0 }).size).toBe(4);
    expect(PARALLEL_PARTS).toBe(4);
  });
});

describe("part retry", () => {
  it("retries one failed part with backoff and then returns its value", async () => {
    const random = () => 0;
    const waits: number[] = [];
    let calls = 0;

    const value = await retryPart(async () => {
      calls += 1;
      if (calls < 3) throw new ApiError(0, NETWORK_ERROR, "offline");
      return "stored";
    }, {
      attempts: 3,
      wait: async (delayMs) => {
        waits.push(delayMs);
      },
      retryable: (error) => error instanceof ApiError && error.code === NETWORK_ERROR,
      random,
    });

    expect(value).toBe("stored");
    expect(calls).toBe(3);
    expect(waits).toEqual([reconnectDelay(0, random), reconnectDelay(1, random)]);
  });

  it("does not retry a refusal", async () => {
    let calls = 0;

    const attempt = retryPart(async () => {
      calls += 1;
      throw new ApiError(415, "unsupported_type", "no");
    }, {
      attempts: 3,
      wait: async () => {
        throw new Error("waited");
      },
      retryable: (error) => error instanceof ApiError && error.code === NETWORK_ERROR,
      random: () => 0,
    });

    await expect(attempt).rejects.toMatchObject({ status: 415 });
    expect(calls).toBe(1);
  });
});

describe("fingerprint", () => {
  it("matches the same name, size, lastModified, and room, and nothing else", () => {
    const file = { name: "clip.mp4", size: 30, lastModified: 90 };
    const same = fingerprintOf(ROOM, file);
    const otherRoom = fingerprintOf("00000000-0000-4000-8000-0000000000bb", file);

    expect(sameFingerprint(same, fingerprintOf(ROOM, { ...file }))).toBe(true);
    expect(fingerprintKey(same)).toBe(fingerprintKey(fingerprintOf(ROOM, file)));
    expect(sameFingerprint(same, otherRoom)).toBe(false);
    expect(sameFingerprint(same, fingerprintOf(ROOM, { ...file, size: 31 }))).toBe(false);
    expect(sameFingerprint(same, fingerprintOf(ROOM, { ...file, lastModified: 91 }))).toBe(false);
    expect(sameFingerprint(same, fingerprintOf(ROOM, { ...file, name: "other.mp4" }))).toBe(false);
  });
});

/** Throws if a caller reads the whole blob instead of slicing it. */
class SealedBlob extends Blob {
  override arrayBuffer(): Promise<ArrayBuffer> {
    throw new Error("whole-file read");
  }

  override text(): Promise<string> {
    throw new Error("whole-file read");
  }

  override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
    throw new Error("whole-file read");
  }

  override bytes(): Promise<Uint8Array<ArrayBuffer>> {
    throw new Error("whole-file read");
  }
}
