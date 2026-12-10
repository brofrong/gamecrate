// Строка очереди на экране загрузки (дизайн §5/§7, спека §5, бриф задачи 11):
// место, сколько ждут (с русским склонением «человек/человека») и оценка времени
// («≈ N мин» / «оцениваем…» / «больше часа»). Задача 10 плана «Автомасштабирование»
// («Запускаем для вас сервер»): пока облако поднимает сервер, место в очереди
// заменяется строкой об этом (`cloudStartingSince`).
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
  it("renders position, total and the eta estimate", () => {
    expect(
      queueLine(queue({ position: 3, total: 7, etaMinutes: 10 }), NOW),
    ).toBe("Вы 3-й в очереди · ждут 7 человек · ≈ 10 мин");
  });

  it("switches to «человека» for 2–4, except 12–14", () => {
    expect(
      queueLine(queue({ position: 1, total: 2, etaMinutes: 5 }), NOW),
    ).toBe("Вы 1-й в очереди · ждут 2 человека · ≈ 5 мин");
    expect(
      queueLine(queue({ position: 1, total: 4, etaMinutes: 5 }), NOW),
    ).toBe("Вы 1-й в очереди · ждут 4 человека · ≈ 5 мин");
    // 22 — последняя цифра 2, но не 12–14 — «человека».
    expect(
      queueLine(queue({ position: 1, total: 22, etaMinutes: 5 }), NOW),
    ).toBe("Вы 1-й в очереди · ждут 22 человека · ≈ 5 мин");
    // 12 — исключение диапазона 12–14 — «человек», как и 11.
    expect(
      queueLine(queue({ position: 1, total: 12, etaMinutes: 5 }), NOW),
    ).toBe("Вы 1-й в очереди · ждут 12 человек · ≈ 5 мин");
    expect(
      queueLine(queue({ position: 1, total: 11, etaMinutes: 5 }), NOW),
    ).toBe("Вы 1-й в очереди · ждут 11 человек · ≈ 5 мин");
    expect(
      queueLine(queue({ position: 1, total: 5, etaMinutes: 5 }), NOW),
    ).toBe("Вы 1-й в очереди · ждут 5 человек · ≈ 5 мин");
  });

  it("eta null shows «оцениваем…», 61 shows «больше часа»", () => {
    expect(
      queueLine(queue({ position: 2, total: 3, etaMinutes: null }), NOW),
    ).toBe("Вы 2-й в очереди · ждут 3 человека · оцениваем…");
    expect(
      queueLine(queue({ position: 2, total: 3, etaMinutes: 61 }), NOW),
    ).toBe("Вы 2-й в очереди · ждут 3 человека · больше часа");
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

  it("без облака — старая строка места в очереди", () => {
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
    ).toBe("Вы 1-й в очереди · ждут 1 человек · ≈ 5 мин");
  });
});
