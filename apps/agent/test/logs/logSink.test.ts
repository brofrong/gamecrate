// LogSink и agentLogger (Task 5): буферизация строк лога агента, маскирование
// секретов, предел буфера и ограничители скорости хвостов.
import { describe, expect, it } from "bun:test";
import { droppedMessage, type LogLine, type LogSource } from "@cg/rpc";
import { Effect, Logger, References } from "effect";
import {
  agentLogger,
  LOG_BUFFER_MAX_LINES,
  LogSink,
} from "../../src/logs/LogSink";
import {
  TAIL_RATE_PER_SERVER,
  TAIL_RATE_PER_SOURCE,
} from "../../src/logs/rateLimit";

/** Строка хвоста для тестов ограничителей скорости. */
const line = (
  source: LogSource,
  message: string,
  stream?: string,
): LogLine => ({
  at: new Date(0).toISOString(),
  source,
  ...(stream !== undefined && { stream }),
  level: "Info",
  message,
});

describe("agentLogger", () => {
  it("stores Info+ with sessionId and jobId columns, logDebug is not stored", () => {
    const sink = LogSink.make();
    const logger = agentLogger(sink);
    Effect.runSync(
      Effect.logInfo("Install finished", { jobId: "j1", appId: 1 }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
      ),
    );
    Effect.runSync(
      Effect.logDebug("should not be stored").pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(References.MinimumLogLevel, "Debug"),
      ),
    );
    const lines = sink.take(10);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      source: "agent",
      level: "Info",
      message: "Install finished",
      installJobId: "j1",
      fields: { jobId: "j1", appId: 1 },
    });
  });

  it("masks the worker token from config", () => {
    const token = `cgw_${"a".repeat(43)}`;
    const sink = LogSink.make([token]);
    const logger = agentLogger(sink);
    Effect.runSync(
      Effect.logError(`token leaked: ${token}`).pipe(
        Effect.provide(Logger.layer([logger])),
      ),
    );
    const [emitted] = sink.take(1);
    expect(emitted?.message).not.toContain(token);
    expect(emitted?.message).toContain("***");
  });

  // Ревью Task 5, round 1, finding #3: `fields` раньше маскировались только
  // общими регексами (`maskSecrets` без `extra`) — точное значение секрета
  // (не похожее ни на JWT, ни на `cgw_…`) в поле проходило как есть.
  it("masks secrets exactly (not just by regex shape) in fields, not only in the message text", () => {
    const secret = "my-exact-worker-secret-value";
    const sink = LogSink.make([secret]);
    const logger = agentLogger(sink);
    Effect.runSync(
      Effect.logInfo("secret in a field", { secretField: secret }).pipe(
        Effect.provide(Logger.layer([logger])),
      ),
    );
    const [emitted] = sink.take(1);
    expect(JSON.stringify(emitted?.fields)).not.toContain(secret);
    expect(emitted?.fields?.secretField).toBe("***");
  });

  it("agentLogger uses the current secret list — a secret added later via addSecret is masked in fields too", () => {
    const secret = "seeded-later-secret-value";
    const sink = LogSink.make();
    const logger = agentLogger(sink);
    sink.addSecret(secret);
    Effect.runSync(
      Effect.logInfo("secret added after construction", {
        secretField: secret,
      }).pipe(Effect.provide(Logger.layer([logger]))),
    );
    const [emitted] = sink.take(1);
    expect(emitted?.fields?.secretField).toBe("***");
  });
});

describe("LogSink buffer and rate limits", () => {
  it("buffer keeps at most 20 000 lines and reports dropped", () => {
    let t = 0;
    const sink = LogSink.make([], () => t);
    for (let i = 0; i < 25_000; i++) {
      // Разные ключи и большой сдвиг времени — ни потолок на ключ, ни общий
      // потолок скорости здесь ни при чём, тест только про предел буфера.
      t = i * 10_000;
      sink.pushTailed(`k${i}`, line("container", `line ${i}`));
    }
    expect(sink.pending()).toBeLessThanOrEqual(LOG_BUFFER_MAX_LINES);
    const taken = sink.take(LOG_BUFFER_MAX_LINES + 10);
    expect(taken[0]?.message).toBe(droppedMessage(5000));
  });

  it("tailed lines over 200/s per source are dropped, agent lines are not", () => {
    // Фиксированные часы — все вызовы в одном окне, результат детерминирован.
    const sink = LogSink.make([], () => 0);
    for (let i = 0; i < 1000; i++) {
      sink.pushTailed("c1", line("container", `c1 ${i}`, "stdout"));
    }
    sink.flushDropped("c1");
    sink.push(line("agent", "Install failed"));
    const taken = sink.take(2000);
    const c1Lines = taken.filter((l) => l.message.startsWith("c1 "));
    expect(c1Lines.length).toBeLessThanOrEqual(TAIL_RATE_PER_SOURCE);
    expect(
      taken.some((l) => l.message === droppedMessage(1000 - c1Lines.length)),
    ).toBe(true);
    expect(taken.some((l) => l.message === "Install failed")).toBe(true);
  });

  it("server-wide cap 500/s across sources", () => {
    const sink = LogSink.make([], () => 0);
    for (const key of ["c1", "c2", "c3"]) {
      for (let i = 0; i < 300; i++) {
        sink.pushTailed(key, line("container", `${key} ${i}`));
      }
    }
    const taken = sink.take(2000);
    const passed = taken.filter((l) => !l.message.startsWith("пропущено"));
    expect(passed.length).toBeLessThanOrEqual(TAIL_RATE_PER_SERVER);
  });

  it("flushDropped emits the pending rate-drop marker immediately, with the same source/stream", () => {
    const sink = LogSink.make([], () => 0);
    for (let i = 0; i < 250; i++) {
      sink.pushTailed("c1", line("container", `c1 ${i}`, "stdout"));
    }
    // Больше от c1 ничего не придёт (хвост закончился) — без flushDropped эти
    // 50 пропущенных строк потерялись бы навсегда.
    sink.flushDropped("c1");
    const taken = sink.take(1000);
    const marker = taken.find((l) => l.message === droppedMessage(50));
    expect(marker).toMatchObject({
      level: "Warn",
      source: "container",
      stream: "stdout",
    });
  });

  // Ревью Task 5, round 1, finding #2: `flushDropped` раньше чистил только
  // счётчики отказов, но не состояние окна ограничителя скорости по ключу —
  // оно росло неограниченно по числу уникальных ключей хвостов.
  it("flushDropped forgets the per-key rate-limiter window, not just the drop counter", () => {
    const sink = LogSink.make([], () => 0);
    for (let i = 0; i < TAIL_RATE_PER_SOURCE; i++) {
      sink.pushTailed("c1", line("container", `c1 ${i}`));
    }
    // Все 200 строк этого окна (той же "секунды") ушли — ни одна не выброшена.
    sink.flushDropped("c1");
    // Без забывания окна следующая строка в то же "время" была бы выброшена
    // (счётчик окна уже на потолке) — с забыванием окно начинается заново.
    sink.pushTailed("c1", line("container", "c1 after flush"));
    const taken = sink.take(1000);
    expect(taken.some((l) => l.message === "c1 after flush")).toBe(true);
  });

  // Итоговое ревью, Important I3: пароль сессии добавляется через `addSecret`
  // на каждый `launch`/переусыновление и убирается через `removeSecret` на
  // каждый `cleanupOnce` — без дедупликации и без `removeSecret` список
  // секретов рос бы без предела на агенте, который живёт долго и держит
  // много сессий подряд.
  it("secret list size stays flat across repeated add/remove cycles and duplicate adds", () => {
    const sink = LogSink.make();
    const baseline = sink.secrets().length;

    for (let i = 0; i < 50; i++) {
      sink.addSecret("session-password-reused");
      expect(sink.secrets().length).toBe(baseline + 1);
      // Дубликат того же значения (переусыновление после перезапуска агента —
      // `adoptRunning` добавляет тот же пароль, что уже был добавлен в `launch`).
      sink.addSecret("session-password-reused");
      expect(sink.secrets().length).toBe(baseline + 1);
      sink.removeSecret("session-password-reused");
      expect(sink.secrets().length).toBe(baseline);
    }
  });

  it("removeSecret of an unknown value is a no-op", () => {
    const sink = LogSink.make(["kept"]);
    sink.removeSecret("never-added");
    expect(sink.secrets()).toEqual(["kept"]);
  });
});
