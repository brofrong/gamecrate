// Модель сцены «Моих игр»: что говорим о сессии в каждом состоянии.
import { describe, expect, it } from "bun:test";
import type { SessionTiming, SessionView } from "@cg/rpc";
import {
  sessionBadge,
  sessionCard,
} from "../../../src/features/session/sessionCard";

const T = Date.parse("2026-12-23T12:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

const timing = (patch: Partial<SessionTiming> = {}): SessionTiming => ({
  serverNow: iso(T),
  launch: [],
  install: [],
  launchNormMs: 60_000,
  ...patch,
});

const view = (patch: Partial<SessionView> = {}): SessionView => ({
  id: "s1",
  appId: 1091500,
  gameName: "Cyberpunk 2077",
  state: "playing",
  streamReady: true,
  failReason: null,
  idleDeadline: null,
  installPercent: null,
  stage: "visible",
  installStage: null,
  hadInstall: false,
  timing: null,
  playedSeconds: 5000,
  previousPlayedAt: null,
  createdAt: iso(T - 60_000),
  queue: null,
  limit: null,
  stopRequested: false,
  installExpected: false,
  streamToken: null,
  steamDialog: null,
  ...patch,
});

const card = (patch: Partial<SessionView> = {}, sinceReceivedMs = 0) =>
  sessionCard(view(patch), { nowServerMs: T, sinceReceivedMs });

describe("sessionCard", () => {
  it("в игре — таймер от playedSeconds плюс время с получения", () => {
    expect(card({}, 47_000)).toEqual({
      tone: "live",
      label: "Игра запущена",
      value: "1:24:07",
      hint: null,
      fill: null,
      open: "Вернуться в игру",
      stop: "Завершить",
    });
  });

  it("на паузе таймер стоит", () => {
    const paused = card({ state: "disconnected" }, 47_000);
    expect(paused.label).toBe("Игра на паузе");
    expect(paused.value).toBe("1:23:20");
    expect(paused.open).toBe("Вернуться в игру");
  });

  it("простой — отсчёт до закрытия вместо таймера", () => {
    const idle = card({
      state: "idle_warning",
      idleDeadline: iso(T + 252_000),
    });
    expect(idle.tone).toBe("alert");
    expect(idle.label).toBe("Игра скоро закроется");
    expect(idle.value).toBe("через 4:12");
  });

  it("лимит тарифа виден только за 10 минут", () => {
    const at = (ms: number) =>
      card({ limit: { deadline: iso(T + ms), reason: "minutes" } });
    expect(at(11 * 60_000).label).toBe("Игра запущена");
    expect(at(9 * 60_000).label).toBe("Часы заканчиваются");
    expect(at(9 * 60_000).value).toBe("через 9:00");
    expect(
      card({ limit: { deadline: iso(T + 60_000), reason: "session_length" } })
        .label,
    ).toBe("Сессия скоро закончится");
  });

  it("очередь — место и оценка, без заливки", () => {
    const queue = {
      position: 2,
      total: 5,
      etaMinutes: 3,
      cloudStartingSince: null,
      cloudStage: null,
    };
    expect(card({ state: "queued", stage: null, queue })).toEqual({
      tone: "busy",
      label: "В очереди",
      value: "≈ 3 мин",
      hint: "Вы 2-й в очереди",
      fill: null,
      open: "Открыть",
      stop: "Выйти из очереди",
    });
    expect(card({ state: "queued", stage: null }).hint).toBe(
      "Ждём свободный сервер",
    );
  });

  it("установка — этап с процентом и заливка", () => {
    const installing = card({
      state: "installing",
      stage: null,
      installStage: "downloading",
      installPercent: 63,
      timing: timing(),
    });
    expect(installing.label).toBe("Устанавливается");
    expect(installing.hint).toBe("Скачиваем игру · 63 %");
    expect(installing.fill).toBeGreaterThan(0.1);
    expect(installing.fill).toBeLessThan(0.55);
    expect(installing.open).toBe("Открыть загрузку");
  });

  it("оценки ещё нет — вместо неё процент или место: в полосе пояснения не видно", () => {
    const installing = card({
      state: "installing",
      stage: null,
      installStage: "downloading",
      installPercent: 63,
    });
    expect(installing.value).toBe("63 %");
    const queue = {
      position: 2,
      total: 5,
      etaMinutes: null,
      cloudStartingSince: null,
      cloudStage: null,
    };
    expect(card({ state: "queued", stage: null, queue }).value).toBe("2-й");
  });

  it("запуск — оценка, этап и заливка", () => {
    const starting = card({
      state: "starting",
      stage: "steam",
      timing: timing({
        launch: [
          {
            stage: "computer",
            startedAt: iso(T - 10_000),
            endedAt: iso(T - 5_000),
            normMs: null,
          },
          {
            stage: "steam",
            startedAt: iso(T - 5_000),
            endedAt: null,
            normMs: null,
          },
        ],
      }),
    });
    expect(starting.label).toBe("Запускается");
    expect(starting.value).toBe("≈ 1 мин");
    expect(starting.hint).toBe("Запускаем Steam");
    expect(starting.fill).toBeGreaterThan(0.2);
  });

  it("playing до окна игры — это ещё запуск", () => {
    expect(card({ stage: "loading", timing: timing() }).label).toBe(
      "Запускается",
    );
  });

  it("вопрос Steam — «Игра ждёт вас» и «Играть», без подробностей", () => {
    const asks = card({
      state: "starting",
      stage: "steam",
      steamDialog: { title: "Error - Steam", since: iso(T) },
    });
    expect(asks.tone).toBe("alert");
    expect(asks.label).toBe("Игра ждёт вас");
    expect(asks.hint).toBeNull();
    expect(asks.open).toBe("Играть");
  });

  it("завершается — без кнопок", () => {
    for (const patch of [
      { stopRequested: true },
      { state: "stopping" as const },
    ]) {
      const done = card(patch);
      expect(done.label).toBe("Завершается…");
      expect(done.open).toBeNull();
      expect(done.stop).toBeNull();
    }
  });
});

describe("sessionBadge", () => {
  it("коротко называет состояние для плитки", () => {
    expect(sessionBadge(view())).toBe("Запущена");
    expect(sessionBadge(view({ stage: "loading" }))).toBe("Запускается");
    expect(sessionBadge(view({ state: "installing" }))).toBe("Устанавливается");
    expect(sessionBadge(view({ state: "queued" }))).toBe("В очереди");
    expect(sessionBadge(view({ stopRequested: true }))).toBe("Завершается");
  });
});
