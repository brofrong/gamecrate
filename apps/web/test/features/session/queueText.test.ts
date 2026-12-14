// Пока облако поднимает сервер (`cloudStartingSince`), место в очереди заменяется
// строкой «Запускаем для вас сервер».
import { describe, expect, it } from "bun:test";
import type { SessionQueue } from "@cg/rpc";
import { queueLine } from "../../../src/features/session/queueText";

const NOW = new Date("2026-12-02T12:00:00.000Z");

const queue = (
  patch: Partial<SessionQueue> & { position: number; total: number },
): SessionQueue => ({
  etaMinutes: null,
  cloudStartingSince: null,
  cloudStage: null,
  ...patch,
});

describe("queueLine", () => {
  it("renders position and the eta estimate without the queue size", () => {
    expect(
      queueLine(queue({ position: 3, total: 7, etaMinutes: 10 }), NOW),
    ).toBe("Вы 3-й в очереди · ≈ 10 мин");
  });

  it("first in line is «Вы следующий», with the people behind if any", () => {
    expect(
      queueLine(queue({ position: 1, total: 1, etaMinutes: 5 }), NOW),
    ).toBe("Вы следующий · ≈ 5 мин");
    expect(
      queueLine(queue({ position: 1, total: 3, etaMinutes: 5 }), NOW),
    ).toBe("Вы следующий · ≈ 5 мин · за вами ещё 2");
  });

  it("eta null shows «оцениваем…», 61 shows «больше часа»", () => {
    expect(
      queueLine(queue({ position: 2, total: 3, etaMinutes: null }), NOW),
    ).toBe("Вы 2-й в очереди · оцениваем…");
    expect(
      queueLine(queue({ position: 2, total: 3, etaMinutes: 61 }), NOW),
    ).toBe("Вы 2-й в очереди · больше часа");
  });

  it("cloud starting 30 с назад → «≈ 2 мин»", () => {
    const since = new Date(NOW.getTime() - 30_000);
    expect(
      queueLine(
        queue({
          position: 1,
          total: 1,
          cloudStartingSince: since.toISOString(),
        }),
        NOW,
      ),
    ).toBe("Запускаем для вас сервер · ≈ 2 мин");
  });

  it("cloud starting 3 мин назад → «почти готово»", () => {
    const since = new Date(NOW.getTime() - 3 * 60_000);
    expect(
      queueLine(
        queue({
          position: 1,
          total: 1,
          cloudStartingSince: since.toISOString(),
        }),
        NOW,
      ),
    ).toBe("Запускаем для вас сервер · почти готово");
  });

  it("shows the cloud server stage when it is known", () => {
    const since = new Date(NOW.getTime() - 30_000);
    expect(
      queueLine(
        queue({
          position: 1,
          total: 1,
          cloudStartingSince: since.toISOString(),
          cloudStage: "ordering",
        }),
        NOW,
      ),
    ).toBe("Запускаем для вас сервер · выделяем машину · ≈ 2 мин");
    expect(
      queueLine(
        queue({
          position: 1,
          total: 1,
          cloudStartingSince: new Date(
            NOW.getTime() - 3 * 60_000,
          ).toISOString(),
          cloudStage: "booting",
        }),
        NOW,
      ),
    ).toBe("Запускаем для вас сервер · система загружается · почти готово");
  });

  it("без облака — строка места в очереди", () => {
    expect(
      queueLine(
        queue({
          position: 1,
          total: 1,
          etaMinutes: 5,
          cloudStartingSince: null,
        }),
        NOW,
      ),
    ).toBe("Вы следующий · ≈ 5 мин");
  });
});
