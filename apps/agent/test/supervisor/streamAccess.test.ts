// Защищённый стрим: ключ Selkies и таблица токенов.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentCommand, AgentReport, StreamAccessEntry } from "@cg/rpc";
import { Effect, Redacted } from "effect";
import { LogSink } from "../../src/logs/LogSink";
import { SHARED_KEYBOARD_LABEL } from "../../src/StreamAccess";
import { commands, failReasons } from "../../src/SessionSupervisor";
import { HOME_GATE_FILE } from "../../src/supervisor/constants";
import {
  type Harness,
  run,
  sessionSpecs,
  start,
  streamUrl,
  OWNER_TOKEN,
  protectedStart,
  until,
} from "./harness";

/**
 * Защищённый стрим Selkies: `StartSession.streamToken` →
 * `SELKIES_MASTER_TOKEN` у агента, таблица «только владелец» уходит в
 * фейковый Selkies (`Bun.serve`, как в test/streamAccess.test.ts) до `StreamReady`.
 */
/** Команда, открывающая ворота дома: к пробам Selkies отношения не имеет. */
const opensGate = (cmd: ReadonlyArray<string>) =>
  cmd.join(" ").includes(HOME_GATE_FILE);

describe("protected stream", () => {
  let server: ReturnType<typeof Bun.serve>;
  let url: string;
  let posts: Array<{
    readonly authorization: string | null;
    readonly body: unknown;
  }> = [];
  let status = 200;
  /**
   * Задержать ответ на самый следующий POST (тесты гонок замка сессии и
   * форкнутого применения): запрос уже попал в `posts` (сериализация POST'ов по
   * сессии проверяется по их порядку там), но ответ Selkies не уйдёт, пока
   * тест не позовёт {@link releaseHeldPost}. Срабатывает один раз — сам
   * сбрасывается в `false` на сработавшем запросе.
   */
  let holdNext = false;
  let heldRelease: (() => void) | undefined;

  /** Отпустить POST, задержанный через `holdNext` (no-op, если ничего не ждёт). */
  const releaseHeldPost = () => {
    heldRelease?.();
    heldRelease = undefined;
  };

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const body = await request.json();
        posts.push({
          authorization: request.headers.get("authorization"),
          body,
        });
        if (holdNext) {
          holdNext = false;
          await new Promise<void>((resolve) => {
            heldRelease = resolve;
          });
        }
        return new Response(status === 200 ? "ok" : "fail", { status });
      },
    });
    url = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => server.stop(true));

  /** Фейковый Selkies этого describe вместо недостижимого `TunnelUpstream` по умолчанию. */
  const tunnelUpstream = () => url;

  /**
   * `h.tick` крутит только планировщик Effect (`Effect.yieldNow`), а не
   * настоящий event loop — реальный `fetch` к фейковому Selkies (`Bun.serve`,
   * сокет — не виртуальное время `TestClock`) без возврата в event loop не
   * продвигается. Настоящая пауза (`setTimeout`), а не счётчик оборотов:
   * первый запрос к только что поднятому `Bun.serve` в тесте иногда дольше
   * прогревается. С предикатом — опрос реальными паузами до условия или
   * `maxMs`, без него — одна короткая пауза, чтобы отдать event loop ход.
   */
  const flushIO = (until: () => boolean = () => true, maxMs = 1000) =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          const step = (elapsed: number) => {
            setTimeout(() => {
              const next = elapsed + 10;
              if (until() || next >= maxMs) resolve();
              else step(next);
            }, 10);
          };
          step(0);
        }),
    );

  /**
   * Копит отчёты через повторные `h.drain`, пока не придёт отчёт по
   * `predicate` или не истечёт `maxMs` — POST до фейкового Selkies отвечает
   * серверу раньше, чем клиентский `fetch` получает ответ и форкнутый fiber
   * лайфсайкла успевает дойти до эмита; один `flushIO` перед одним `h.drain`
   * этого не гарантирует.
   */
  const drainUntil = (
    h: Harness,
    predicate: (r: AgentReport) => boolean,
    maxMs = 2000,
  ) =>
    Effect.gen(function* () {
      let acc: Array<AgentReport> = [];
      let elapsed = 0;
      while (elapsed < maxMs) {
        yield* h.tick("0 seconds");
        acc = acc.concat(yield* h.drain);
        if (acc.some(predicate)) return acc;
        yield* flushIO();
        elapsed += 10;
      }
      return acc;
    });

  /** Команда `SetStreamAccess` с нужными `sessionId`/`version`/`tokens` (по умолчанию — к "s1"). */
  const setAccess = (
    version: number,
    tokens: ReadonlyArray<StreamAccessEntry> = [],
    sessionId = "s1",
  ): Extract<AgentCommand, { _tag: "SetStreamAccess" }> => ({
    _tag: "SetStreamAccess",
    sessionId,
    version,
    tokens,
  });

  /** Одна строка таблицы токенов гостя для тестов. */
  const entry = (
    rawToken: string,
    role: "controller" | "viewer",
    slot: number | null = null,
    mkControl = false,
  ): StreamAccessEntry => ({
    token: Redacted.make(rawToken),
    role,
    slot,
    mkControl,
  });

  it("StartSession со streamToken: в окружении контейнера SELKIES_MASTER_TOKEN длиной 32, не равный streamToken", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          expect(masterToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
          expect(masterToken).not.toBe(OWNER_TOKEN);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it('таблица "только владелец" уходит в Selkies до StreamReady', () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          const reports = yield* drainUntil(h, (r) => r._tag === "StreamReady");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          expect(posts).toEqual([
            {
              authorization: `Bearer ${masterToken}`,
              body: {
                [OWNER_TOKEN]: {
                  role: "controller",
                  slot: 1,
                  mk_control: true,
                  kb_control: false,
                },
              },
            },
          ]);
          expect(reports).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: true,
              sharedKeyboard: false,
            },
          ]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("/api/tokens отвечает 500 до таймаута старта — Failed с failReasons.streamAccess, StreamReady нет", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 500;
          yield* h.supervisor.handle(protectedStart);
          // Виртуальные 2 с за раз (не один большой тик): настоящему fetch к
          // фейковому Selkies нужны настоящие обороты event loop (`flushIO`)
          // между повторами, а не только планировщик Effect.
          const early: Array<AgentReport> = [];
          for (let i = 0; i < 59; i++) {
            yield* h.tick("2 seconds");
            early.push(...(yield* h.drain));
            yield* flushIO();
          }
          expect(early.filter((r) => r._tag !== "Heartbeat")).toEqual([]);
          yield* h.tick("4 seconds");
          const reports = yield* drainUntil(h, (r) => r._tag === "Failed");
          expect(reports.filter((r) => r._tag !== "Heartbeat")).toEqual([
            {
              _tag: "Failed",
              sessionId: "s1",
              reason: failReasons.streamAccess,
            },
          ]);
          expect(posts.length).toBeGreaterThan(0);
          expect(h.fake.state.calls).toContain("remove cg-session-s1");
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("защищённая сессия пробуется commands.probeWithKey, ключа в аргументах docker exec нет", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          const reports = yield* drainUntil(h, (r) => r._tag === "StreamReady");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          expect(reports).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: true,
              sharedKeyboard: false,
            },
          ]);
          const probes = h.fake.state.execCalls.filter(
            (cmd) => cmd[0] === "sh" && !opensGate(cmd),
          );
          expect(probes.length).toBeGreaterThan(0);
          for (const cmd of probes) expect(cmd).toEqual(commands.probeWithKey);
          // Ключ — только в $SELKIES_MASTER_TOKEN окружения контейнера,
          // никогда литералом в аргументах `docker exec`.
          const flat = JSON.stringify(h.fake.state.execCalls);
          expect(flat).not.toContain(masterToken);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("без streamToken: окружения ключа нет, проба commands.probe, StreamReady.protected = false", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle(start);
        yield* h.tick("0 seconds");
        const spec = sessionSpecs(h.fake)[0];
        expect(spec?.env.SELKIES_MASTER_TOKEN).toBeUndefined();
        const probes = h.fake.state.execCalls.filter(
          (cmd) => cmd[0] === "curl" || (cmd[0] === "sh" && !opensGate(cmd)),
        );
        expect(probes.length).toBeGreaterThan(0);
        for (const cmd of probes) expect(cmd).toEqual(commands.probe);
        expect(yield* h.drain).toEqual([
          {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl,
            protected: false,
            sharedKeyboard: false,
          },
        ]);
      }),
    ));

  it("усыновление с ключом в docker inspect: POST не шлётся, protected true; без ключа — false", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          expect(
            (yield* h.supervisor.snapshot).map((s) => s.sessionId).sort(),
          ).toEqual(["a", "b"]);
          const reports = (yield* h.drain).filter(
            (r) => r._tag === "StreamReady",
          );
          expect(
            reports.sort((x, y) => x.sessionId.localeCompare(y.sessionId)),
          ).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "a",
              streamUrl: "http://cg-session-a:8080",
              protected: true,
              sharedKeyboard: false,
            },
            {
              _tag: "StreamReady",
              sessionId: "b",
              streamUrl: "http://cg-session-b:8080",
              protected: false,
              sharedKeyboard: false,
            },
          ]);
          // Усыновлённая сессия не знает таблицы токенов (`session.access`
          // остаётся неизвестным) — POST владельца агент не повторяет.
          expect(posts).toEqual([]);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "a", "client", "upper"), {
          recursive: true,
        });
        mkdirSync(join(fake.state.scratch, "b", "client", "upper"), {
          recursive: true,
        });
        fake.state.existing = [
          {
            name: "cg-session-a",
            labels: {
              "cg.session": "a",
              "cg.slot": "1",
              "cg.app": "1794680",
              "cg.user": "ua",
              "cg.base-version": "3",
            },
            running: true,
            env: ["PASSWD=pw-a", "SELKIES_MASTER_TOKEN=key-a"],
          },
          {
            name: "cg-session-b",
            labels: {
              "cg.session": "b",
              "cg.slot": "2",
              "cg.app": "1794680",
              "cg.user": "ub",
              "cg.base-version": "3",
            },
            running: true,
            env: ["PASSWD=pw-b"],
          },
        ];
        posts = [];
        status = 200;
      },
      { tunnelUpstream },
    ));

  it("усыновление живой сессии с меткой общей клавиатуры: StreamReady.sharedKeyboard true, повтор StartSession сохраняет его (задача 2)", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const reports = (yield* h.drain).filter(
            (r) => r._tag === "StreamReady",
          );
          expect(reports).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: false,
              sharedKeyboard: true,
            },
          ]);
          // Повтор StartSession той же сессии (ветка `known.phase === "ready"`)
          // — агент повторяет sharedKeyboard, не трогая Docker заново.
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(
            (yield* h.drain).filter((r) => r._tag === "StreamReady"),
          ).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: false,
              sharedKeyboard: true,
            },
          ]);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "s1", "client", "upper"), {
          recursive: true,
        });
        fake.state.existing = [
          {
            name: "cg-session-s1",
            labels: {
              "cg.session": "s1",
              "cg.slot": "1",
              "cg.app": "1794680",
              "cg.user": "u1",
              "cg.base-version": "3",
              [SHARED_KEYBOARD_LABEL]: "1",
            },
            running: true,
            env: ["PASSWD=pw-s1"],
          },
        ];
        posts = [];
        status = 200;
      },
      { tunnelUpstream },
    ));

  it("повторный StartSession готовой сессии повторяет StreamReady с тем же protected", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          const reports = yield* drainUntil(h, (r) => r._tag === "StreamReady");
          expect(reports).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: true,
              sharedKeyboard: false,
            },
          ]);
          // Повтор (переотправка оркестратором) — сессия уже в фазе "ready":
          // агент повторяет и StreamReady, и GameState, не трогая Docker.
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "StreamReady",
              sessionId: "s1",
              streamUrl,
              protected: true,
              sharedKeyboard: false,
            },
            { _tag: "GameState", sessionId: "s1", running: false },
          ]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("главный ключ передан в LogSink.addSecret при старте и при усыновлении, снят в cleanupOnce", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          // Усыновление (сессия "a"): ключ уже в секретах к моменту, когда
          // тело теста получает управление — тем же путём, что и пароль:
          // в LogSink до старта хвостов.
          expect(sink.secrets()).toContain("key-a");
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "a" });
          yield* until(h, () =>
            h.fake.state.calls.includes("remove cg-session-a"),
          );
          expect(sink.secrets()).not.toContain("key-a");

          // Свежий защищённый старт (сессия "s1").
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          expect(masterToken).toBeDefined();
          expect(sink.secrets()).toContain(masterToken as string);
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* until(h, () =>
            h.fake.state.calls.includes("remove cg-session-s1"),
          );
          expect(sink.secrets()).not.toContain(masterToken);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "a", "client", "upper"), {
          recursive: true,
        });
        fake.state.existing = [
          {
            name: "cg-session-a",
            labels: {
              "cg.session": "a",
              "cg.slot": "1",
              "cg.app": "1794680",
              "cg.user": "ua",
              "cg.base-version": "3",
            },
            running: true,
            env: ["PASSWD=pw-a", "SELKIES_MASTER_TOKEN=key-a"],
          },
        ];
      },
      { logSink: sink, tunnelUpstream },
    );
  });

  it("SetStreamAccess: полная таблица уходит в Selkies, отчёт StreamAccessApplied с той же версией", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          posts = [];
          const guestToken = "guest-raw-token";
          yield* h.supervisor.handle(
            setAccess(1, [entry(guestToken, "viewer")]),
          );
          yield* h.tick("0 seconds");
          // Применение форкнуто — `handle` возвращается до того, как POST
          // дошёл до Selkies.
          const applied = yield* drainUntil(
            h,
            (r) => r._tag === "StreamAccessApplied",
          );
          expect(posts).toEqual([
            {
              authorization: `Bearer ${masterToken}`,
              body: {
                [guestToken]: {
                  role: "viewer",
                  slot: null,
                  mk_control: false,
                  kb_control: false,
                },
              },
            },
          ]);
          expect(applied).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 1 },
          ]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("версия старше применённой игнорируется: POST и отчёта нет", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          posts = [];
          yield* h.supervisor.handle(setAccess(2, [entry("g2", "viewer")]));
          yield* h.tick("0 seconds");
          expect(
            yield* drainUntil(h, (r) => r._tag === "StreamAccessApplied"),
          ).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 2 },
          ]);
          posts = [];
          yield* h.supervisor.handle(setAccess(1, [entry("g1", "viewer")]));
          yield* h.tick("0 seconds");
          expect(posts).toEqual([]);
          expect(yield* h.drain).toEqual([]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("та же версия повторно — POST и Applied (оркестратор сбросил applied после Connected)", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          posts = [];
          yield* h.supervisor.handle(setAccess(1, [entry("g1", "viewer")]));
          yield* h.tick("0 seconds");
          expect(
            yield* drainUntil(h, (r) => r._tag === "StreamAccessApplied"),
          ).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 1 },
          ]);
          posts = [];
          yield* h.supervisor.handle(setAccess(1, [entry("g1", "viewer")]));
          yield* h.tick("0 seconds");
          const secondApplied = yield* drainUntil(
            h,
            (r) => r._tag === "StreamAccessApplied",
          );
          expect(posts.length).toBe(1);
          expect(secondApplied).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 1 },
          ]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("Selkies 500 — StreamAccessFailed с версией, в reason нет токенов", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          posts = [];
          status = 500;
          const guestToken = "guest-secret-500";
          yield* h.supervisor.handle(
            setAccess(1, [entry(guestToken, "viewer")]),
          );
          yield* h.tick("0 seconds");
          const reports = yield* drainUntil(
            h,
            (r) => r._tag === "StreamAccessFailed",
          );
          expect(reports).toHaveLength(1);
          const [failed] = reports;
          expect(failed).toMatchObject({
            _tag: "StreamAccessFailed",
            sessionId: "s1",
            version: 1,
          });
          const reason =
            failed?._tag === "StreamAccessFailed" ? failed.reason : "";
          expect(reason.length).toBeGreaterThan(0);
          expect(reason).not.toContain(guestToken);
          expect(reason.toLowerCase()).not.toContain("token=");
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("чужая или незащищённая сессия — StreamAccessFailed, POST нет", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          // Неизвестная агенту сессия.
          yield* h.supervisor.handle(
            setAccess(1, [entry("g1", "viewer")], "unknown-session"),
          );
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "StreamAccessFailed",
              sessionId: "unknown-session",
              version: 1,
              reason: expect.any(String),
            },
          ]);
          expect(posts).toEqual([]);

          // Своя сессия, но без защищённого стрима (StartSession без streamToken).
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          yield* h.drain;
          posts = [];
          yield* h.supervisor.handle(setAccess(1, [entry("g1", "viewer")]));
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([
            {
              _tag: "StreamAccessFailed",
              sessionId: "s1",
              version: 1,
              reason: expect.any(String),
            },
          ]);
          expect(posts).toEqual([]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("повтор: каждые 30 с заново шлёт последнюю известную таблицу токенов", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          const ownerBody = {
            [OWNER_TOKEN]: {
              role: "controller",
              slot: 1,
              mk_control: true,
              kb_control: false,
            },
          };
          posts = [];
          yield* h.tick("30 seconds");
          yield* flushIO(() => posts.length > 0);
          expect(posts).toEqual([
            { authorization: `Bearer ${masterToken}`, body: ownerBody },
          ]);
          // Второй тик — повтор остаётся периодическим, не одноразовым.
          posts = [];
          yield* h.tick("30 seconds");
          yield* flushIO(() => posts.length > 0);
          expect(posts).toEqual([
            { authorization: `Bearer ${masterToken}`, body: ownerBody },
          ]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("усыновлённая сессия без известной таблицы: тик 30 с — POST не шлёт", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const reports = yield* h.drain;
          expect(
            reports.some(
              (r) => r._tag === "StreamReady" && r.sessionId === "a",
            ),
          ).toBe(true);
          posts = [];
          yield* h.tick("30 seconds");
          yield* flushIO();
          expect(posts).toEqual([]);
        }),
      (fake) => {
        mkdirSync(join(fake.state.scratch, "a", "client", "upper"), {
          recursive: true,
        });
        fake.state.existing = [
          {
            name: "cg-session-a",
            labels: {
              "cg.session": "a",
              "cg.slot": "1",
              "cg.app": "1794680",
              "cg.user": "ua",
              "cg.base-version": "3",
            },
            running: true,
            env: ["PASSWD=pw-a", "SELKIES_MASTER_TOKEN=key-a"],
          },
        ];
        posts = [];
        status = 200;
      },
      { tunnelUpstream },
    ));

  it("токены гостей переданы в addSecret; выбывший из таблицы токен снят removeSecret", () => {
    const sink = LogSink.make();
    return run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          const guest1 = "guest-token-1";
          const guest2 = "guest-token-2";
          yield* h.supervisor.handle(
            setAccess(1, [
              entry(guest1, "viewer"),
              entry(guest2, "controller", 2, true),
            ]),
          );
          yield* h.tick("0 seconds");
          expect(
            yield* drainUntil(h, (r) => r._tag === "StreamAccessApplied"),
          ).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 1 },
          ]);
          expect(sink.secrets()).toContain(guest1);
          expect(sink.secrets()).toContain(guest2);

          // Новая таблица без guest1 — его токен снят из маскирования,
          // guest2 остаётся.
          yield* h.supervisor.handle(
            setAccess(2, [entry(guest2, "controller", 2, true)]),
          );
          yield* h.tick("0 seconds");
          expect(
            yield* drainUntil(h, (r) => r._tag === "StreamAccessApplied"),
          ).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 2 },
          ]);
          expect(sink.secrets()).not.toContain(guest1);
          expect(sink.secrets()).toContain(guest2);
        }),
      undefined,
      { logSink: sink, tunnelUpstream },
    );
  });

  it("повтор таблицы владельца до StreamReady берёт последнюю таблицу SetStreamAccess, не захваченную при форке", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 500;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* flushIO(() => posts.length > 0);
          // Первая попытка «только владелец» провалилась — postOwnerTable
          // спит до следующего повтора (`READY_POLL`), замок сессии свободен.
          expect(posts.length).toBe(1);
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;
          expect(posts[0]).toEqual({
            authorization: `Bearer ${masterToken}`,
            body: {
              [OWNER_TOKEN]: {
                role: "controller",
                slot: 1,
                mk_control: true,
                kb_control: false,
              },
            },
          });

          // SetStreamAccess с таблицей гостя успевает применить и
          // отчитаться, пока postOwnerTable ещё спит между повторами.
          posts = [];
          status = 200;
          const guestToken = "guest-not-captured-at-fork";
          yield* h.supervisor.handle(
            setAccess(1, [entry(guestToken, "viewer")]),
          );
          yield* h.tick("0 seconds");
          expect(
            yield* drainUntil(h, (r) => r._tag === "StreamAccessApplied"),
          ).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 1 },
          ]);
          expect(posts).toEqual([
            {
              authorization: `Bearer ${masterToken}`,
              body: {
                [guestToken]: {
                  role: "viewer",
                  slot: null,
                  mk_control: false,
                  kb_control: false,
                },
              },
            },
          ]);

          // Следующий повтор postOwnerTable (тот же замок сессии) должен
          // отдать Selkies уже таблицу гостя, а не таблицу «только владелец»,
          // захваченную до цикла повторов, — иначе он затёр бы применённых
          // гостей назад.
          posts = [];
          yield* h.tick("2 seconds");
          yield* flushIO(() => posts.length > 0);
          expect(posts).toEqual([
            {
              authorization: `Bearer ${masterToken}`,
              body: {
                [guestToken]: {
                  role: "viewer",
                  slot: null,
                  mk_control: false,
                  kb_control: false,
                },
              },
            },
          ]);
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("гонка SetStreamAccess N и N+1 при зависшем первом POST: Selkies получает последним N+1", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");
          const spec = sessionSpecs(h.fake)[0];
          const masterToken = spec?.env.SELKIES_MASTER_TOKEN;

          posts = [];
          holdNext = true;
          yield* h.supervisor.handle(setAccess(1, [entry("g1", "viewer")]));
          yield* h.tick("0 seconds");
          yield* flushIO(() => posts.length > 0);
          // POST версии 1 дошёл до Selkies и завис в ответе — замок сессии
          // занят, пока он не отпущен.
          expect(posts.length).toBe(1);
          expect(posts[0]?.body).toEqual({
            g1: {
              role: "viewer",
              slot: null,
              mk_control: false,
              kb_control: false,
            },
          });

          // Версия 2 форкается следом, но не обходит замок — Selkies не
          // получает её POST, пока не ответит на версию 1.
          yield* h.supervisor.handle(setAccess(2, [entry("g2", "viewer")]));
          yield* h.tick("0 seconds");
          yield* flushIO();
          expect(posts.length).toBe(1);

          releaseHeldPost();
          let allReports: Array<AgentReport> = [];
          for (let i = 0; i < 100; i++) {
            yield* h.tick("0 seconds");
            allReports = allReports.concat(yield* h.drain);
            if (
              allReports.filter((r) => r._tag === "StreamAccessApplied")
                .length >= 2
            )
              break;
            yield* flushIO();
          }
          // Последний POST, который получил Selkies, — таблица версии 2, не
          // версия 1, восстановленная её собственным зависшим ответом.
          expect(posts).toEqual([
            {
              authorization: `Bearer ${masterToken}`,
              body: {
                g1: {
                  role: "viewer",
                  slot: null,
                  mk_control: false,
                  kb_control: false,
                },
              },
            },
            {
              authorization: `Bearer ${masterToken}`,
              body: {
                g2: {
                  role: "viewer",
                  slot: null,
                  mk_control: false,
                  kb_control: false,
                },
              },
            },
          ]);
          // Обе версии в итоге применены (порядок самих отчётов — побочное
          // дело планировщика Effect сразу после освобождения замка; строго
          // закреплён только порядок POST к Selkies выше).
          expect(
            allReports.filter((r) => r._tag === "StreamAccessApplied"),
          ).toEqual([
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 1 },
            { _tag: "StreamAccessApplied", sessionId: "s1", version: 2 },
          ]);
        }),
      undefined,
      { tunnelUpstream },
    ));

  it("зависший POST SetStreamAccess не задерживает обработку следующей команды", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          posts = [];
          status = 200;
          yield* h.supervisor.handle(protectedStart);
          yield* h.tick("0 seconds");
          yield* drainUntil(h, (r) => r._tag === "StreamReady");

          posts = [];
          holdNext = true; // Selkies никогда не отвечает на этот POST.
          // Если бы применение шло инлайн, этот
          // `yield*` не вернулся бы без настоящих `POST_TOKENS_TIMEOUT` (5 с)
          // или освобождения зависшего POST — ни того, ни другого здесь нет.
          yield* h.supervisor.handle(setAccess(1, [entry("g1", "viewer")]));
          yield* h.tick("0 seconds");
          yield* flushIO(() => posts.length > 0);
          expect(posts.length).toBe(1);

          // Следующая команда той же сессии обрабатывается как обычно, не
          // дожидаясь зависшего POST — в проде так же не блокируется
          // OpenTunnel/StopSession других сессий в общем потоке команд
          // оркестратора (`OrchestratorLink` разбирает их по очереди).
          yield* h.supervisor.handle({ _tag: "StopSession", sessionId: "s1" });
          yield* until(h, () =>
            h.fake.state.calls.includes("remove cg-session-s1"),
          );
          expect(h.fake.state.calls).toContain("remove cg-session-s1");
        }),
      undefined,
      { tunnelUpstream },
    ));
});
