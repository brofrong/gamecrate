import { describe, expect, it } from "bun:test";
import {
  type PartPut,
  uploadArchive,
} from "../../../../src/features/admin/ownGames/upload";

const sha256Hex = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

/** Файл из 25 байт: части по 10 — 10, 10 и 5 байт, у каждой свои байты. */
const file = () =>
  new File([Uint8Array.from({ length: 25 }, (_, i) => i)], "game.tar.gz");

type Call = { n: number; bytes: Uint8Array; sha256: string };

const recordingPut = (failFirst: Map<number, number> = new Map()) => {
  const calls: Call[] = [];
  const put: PartPut = async ({ n, body, sha256 }) => {
    calls.push({ n, bytes: new Uint8Array(await body.arrayBuffer()), sha256 });
    const left = failFirst.get(n) ?? 0;
    if (left > 0) {
      failFirst.set(n, left - 1);
      throw new Error("сеть");
    }
  };
  return { calls, put };
};

describe("uploadArchive", () => {
  it("шлёт только недостающие части, по порядку", async () => {
    const { calls, put } = recordingPut();
    await uploadArchive(
      file(),
      { versionId: "v1", partBytes: 10, done: new Set([1]) },
      { onProgress: () => {}, put, sleep: async () => {} },
    );
    expect(calls.map((c) => c.n)).toEqual([2, 3]);
    expect(calls.map((c) => c.bytes.length)).toEqual([10, 5]);
  });

  it("хеш части — SHA-256 её байтов", async () => {
    const { calls, put } = recordingPut();
    await uploadArchive(
      file(),
      { versionId: "v1", partBytes: 10, done: new Set() },
      { onProgress: () => {}, put, sleep: async () => {} },
    );
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.sha256).toBe(sha256Hex(call.bytes));
    expect(calls[1]?.bytes[0]).toBe(10);
  });

  it("ошибка части 2 дважды — повторяет с паузой 2 и 4 с и доходит до конца", async () => {
    const { calls, put } = recordingPut(new Map([[2, 2]]));
    const pauses: number[] = [];
    const progress: number[] = [];
    await uploadArchive(
      file(),
      { versionId: "v1", partBytes: 10, done: new Set([1]) },
      {
        onProgress: (sent) => progress.push(sent),
        put,
        sleep: async (ms) => {
          pauses.push(ms);
        },
      },
    );
    expect(calls.map((c) => c.n)).toEqual([2, 2, 2, 3]);
    expect(pauses).toEqual([2000, 4000]);
    expect(progress.at(-1)).toBe(25);
  });

  it("после пяти неудачных попыток части сдаётся с ошибкой", async () => {
    const { calls, put } = recordingPut(new Map([[1, 100]]));
    const pauses: number[] = [];
    await expect(
      uploadArchive(
        file(),
        { versionId: "v1", partBytes: 10, done: new Set() },
        {
          onProgress: () => {},
          put,
          sleep: async (ms) => {
            pauses.push(ms);
          },
        },
      ),
    ).rejects.toThrow();
    expect(calls).toHaveLength(5);
    expect(pauses).toEqual([2000, 4000, 8000, 16000]);
  });

  it("отмена через signal останавливает загрузку до следующей части", async () => {
    const controller = new AbortController();
    const calls: number[] = [];
    const put: PartPut = async ({ n }) => {
      calls.push(n);
      controller.abort();
    };
    await expect(
      uploadArchive(
        file(),
        { versionId: "v1", partBytes: 10, done: new Set() },
        {
          onProgress: () => {},
          put,
          signal: controller.signal,
          sleep: async () => {},
        },
      ),
    ).rejects.toThrow();
    expect(calls).toEqual([1]);
  });
});
