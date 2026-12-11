// План места в общей библиотеке: разрешить копирование, ждать удаления или вытеснить версии.
import { describe, expect, it } from "bun:test";
import type { EvictionCandidate } from "@cg/db";
import {
  planSpace,
  SHARED_RESERVE_BYTES,
} from "../../src/installs/sharedSpace";

const GiB = 1024 ** 3;

const candidate = (id: string, sizeBytes: number): EvictionCandidate => ({
  id,
  appId: 570,
  buildId: id,
  path: `games/570/${id}`,
  sizeBytes,
  lastLaunchAt: null,
  publishedAt: new Date("2026-12-01T00:00:00Z"),
  stale: false,
});

/** Свободно ровно под `need` с запасом, за вычетом `inFlight`. */
const exactFree = (needBytes: number, inFlightBytes: number) =>
  needBytes + inFlightBytes + SHARED_RESERVE_BYTES;

describe("planSpace", () => {
  it("grants when free minus in-flight covers need plus reserve", () => {
    expect(SHARED_RESERVE_BYTES).toBe(20 * GiB);
    const input = {
      freeBytes: 100 * GiB,
      inFlightBytes: 30 * GiB,
      deletingCount: 0,
      candidates: [],
    };
    expect(planSpace({ ...input, needBytes: 50 * GiB })).toEqual({
      _tag: "Grant",
    });
    expect(planSpace({ ...input, needBytes: 51 * GiB })._tag).not.toBe("Grant");
  });

  it("waits while versions are deleting", () => {
    expect(
      planSpace({
        freeBytes: 10 * GiB,
        inFlightBytes: 0,
        needBytes: 50 * GiB,
        deletingCount: 1,
        candidates: [candidate("a", 100 * GiB)],
      }),
    ).toEqual({ _tag: "Wait", reason: "deleting" });
  });

  it("evicts oldest until deficit covered", () => {
    const candidates = ["a", "b", "c", "d"].map((id) =>
      candidate(id, 10 * GiB),
    );
    const plan = planSpace({
      freeBytes: exactFree(40 * GiB, 5 * GiB) - 25 * GiB,
      inFlightBytes: 5 * GiB,
      needBytes: 40 * GiB,
      deletingCount: 0,
      candidates,
    });
    expect(plan).toEqual({
      _tag: "Evict",
      versions: candidates.slice(0, 3),
      deficitBytes: 25 * GiB,
    });
  });

  it("waits full when candidates cannot cover", () => {
    expect(
      planSpace({
        freeBytes: 30 * GiB,
        inFlightBytes: 0,
        needBytes: 50 * GiB,
        deletingCount: 0,
        candidates: [candidate("a", 10 * GiB), candidate("b", 10 * GiB)],
      }),
    ).toEqual({ _tag: "Wait", reason: "full" });
  });

  it("never grants on negative free space", () => {
    const input = {
      freeBytes: -5 * GiB,
      inFlightBytes: 0,
      needBytes: 0,
      deletingCount: 0,
    };
    expect(planSpace({ ...input, candidates: [] })).toEqual({
      _tag: "Wait",
      reason: "full",
    });
    expect(
      planSpace({ ...input, candidates: [candidate("a", 30 * GiB)] }),
    ).toEqual({
      _tag: "Evict",
      versions: [candidate("a", 30 * GiB)],
      deficitBytes: 25 * GiB,
    });
  });
});
