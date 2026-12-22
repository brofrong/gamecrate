// Планировщик и диспетчер установки для игр Epic Games Store: размещение без
// клиента Steam, свежесть копии (`buildId` против `egs_games.buildVersion`), код
// обмена Legendary перед `StartSession`/`InstallGame`, выключатель и причины отказа.
import { describe, expect, it } from "bun:test";
import {
  Db,
  egsGames,
  epicAccounts,
  games,
  installJobs,
  saveEgsSettings,
  sessions,
  sharedRuntimes,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type AgentReport,
  type AgentRoles,
  epicDisabledReason,
  epicExchangeFailedReason,
  epicRelinkReason,
} from "@cg/rpc";
import { asc, eq } from "drizzle-orm";
import { Effect, Fiber, Layer, Redacted, References, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { AgentHub, type AgentHubEvent } from "../../src/agents/AgentHub";
import { Selectel } from "../../src/cloud/Selectel";
import { EpicTokenError, EpicTokens } from "../../src/epic/EpicTokens";
import { InstallDispatcher } from "../../src/installs/InstallDispatcher";
import * as InstallRepo from "../../src/installs/InstallRepo";
import * as Scheduler from "../../src/scheduler/Scheduler";
import { SessionRunner } from "../../src/sessions/SessionRunner";
import { SteamLoginSeeds } from "../../src/steamLogin/SteamLoginSeeds";
import { SteamLoginSeedsTest } from "../seedKey";
import {
  at,
  connectWorker,
  type FakeHub,
  insertSession,
  installOn,
  like,
  makeFakeHub,
  seedUsers,
} from "../support";

type Env =
  | Db
  | AgentHub
  | EpicTokens
  | InstallDispatcher
  | SessionRunner
  | SteamLoginSeeds
  | Selectel
  | Scope.Scope;

/**
 * Как `EpicTokens.fake`, но со счётчиком вызовов `exchangeCode`/`accessToken`:
 * тесты, где к Epic не должно быть ни единого обращения (выключатель, отвязка
 * до прохода), проверяют это прямо счётчиком, а не только по отсутствию задачи/команды.
 * Дублирует логику `EpicTokens.fake` вместо изменения самого фейка — чтобы
 * существующие вызовы `EpicTokens.fake` остались как есть.
 */
const fakeEpicTokensCounted = (
  codes: Readonly<Record<string, string | "relink" | "unavailable">>,
  calls: { count: number },
): Layer.Layer<EpicTokens> => {
  const resolve = (userId: string) => {
    calls.count++;
    const value = codes[userId];
    if (value === undefined)
      return Effect.fail(new EpicTokenError({ kind: "notLinked" }));
    if (value === "relink")
      return Effect.fail(new EpicTokenError({ kind: "relink" }));
    if (value === "unavailable")
      return Effect.fail(new EpicTokenError({ kind: "unavailable" }));
    return Effect.succeed(Redacted.make(value));
  };
  return Layer.succeed(EpicTokens, {
    accessToken: resolve,
    exchangeCode: resolve,
    link: () => Effect.succeed("linked" as const),
    revoke: () => Effect.void,
  });
};

/**
 * `EpicTokens`, чей `exchangeCode`/`accessToken` не отвечает никогда — Epic
 * «завис»: проверяем, что общий срок кода обмена не
 * даёт такому вызову остановить проход планировщика/диспетчера.
 */
const hangingEpicTokens = (calls: { count: number }): Layer.Layer<EpicTokens> =>
  Layer.succeed(EpicTokens, {
    accessToken: () => {
      calls.count++;
      return Effect.never;
    },
    exchangeCode: () => {
      calls.count++;
      return Effect.never;
    },
    link: () => Effect.succeed("linked" as const),
    revoke: () => Effect.void,
  });

/**
 * Прогоняет `pass` (проход планировщика или диспетчера) в отдельном fiber'е
 * под `TestClock` и двигает виртуальное время по секунде (с настоящей паузой
 * между шагами — fiber ходит в Postgres), пока проход не закончится; отдаёт
 * число продвинутых виртуальных секунд. Висящий проход — тест падает через
 * 60 виртуальных секунд, а не виснет сам.
 */
const runUnderTestClock = <E, R>(pass: Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(pass);
    for (let seconds = 0; seconds <= 60; seconds++) {
      // На занятом раннере CI Postgres отвечает сотни мс, а виртуальное время не ждёт.
      yield* Effect.promise(() => Bun.sleep(100));
      if (fiber.pollUnsafe() !== undefined) {
        yield* Fiber.join(fiber);
        return seconds;
      }
      yield* TestClock.adjust("1 second");
    }
    yield* Fiber.interrupt(fiber);
    return yield* Effect.die(
      new Error("pass did not finish in 60 virtual seconds"),
    );
  }).pipe(Effect.provide(TestClock.layer()));

/**
 * Окружение теста: как в `install.test.ts`, но код(-ы) обмена Epic — свои на
 * каждый тест (`codes`), а не общий пустой фейк из `support.ts`/`install.test.ts`
 * (там он нужен лишь как заглушка для не-EGS тестов). `calls` — счётчик
 * обращений к `EpicTokens` этого запуска для тестов «к Epic не обратились».
 */
const run = <A, E>(
  body: (fake: FakeHub) => Effect.Effect<A, E, Env>,
  codes: Readonly<Record<string, string | "relink" | "unavailable">> = {},
  calls?: { count: number },
  tokens?: Layer.Layer<EpicTokens>,
) => {
  const fake = makeFakeHub();
  return Effect.runPromise(
    Effect.scoped(body(fake)).pipe(
      Effect.provideService(References.MinimumLogLevel, "Error"),
      Effect.provide(
        Layer.mergeAll(
          InstallDispatcher.layerWithoutLoops(),
          SessionRunner.layerWithoutLoops(),
        ).pipe(
          Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
          Layer.provideMerge(SteamLoginSeedsTest),
          Layer.provideMerge(
            tokens ??
              (calls === undefined
                ? EpicTokens.fake(codes)
                : fakeEpicTokensCounted(codes, calls)),
          ),
          Layer.provideMerge(Selectel.notConfigured),
          Layer.provideMerge(DbTest),
          Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
        ),
      ),
    ),
  );
};

/** Роли игрового сервера: и сессии, и установки в свою библиотеку. */
const GAME_SERVER: AgentRoles = ["worker", "gamestore"];

/** appId каталога EGS в тестах (диапазон `isEgsAppId`). */
const EGS_APP = 1_800_000_321;

/** Строка каталога EGS (`egs_games`); заводит также `games`, на которую ссылается `appId`. */
const seedEgsGame = (
  appId: number,
  overrides: Partial<typeof egsGames.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(games)
      .values({ appId, name: overrides.title ?? `game-${appId}` })
      .onConflictDoNothing();
    yield* db.insert(egsGames).values({
      appId,
      appName: `app-${appId}`,
      namespace: `ns-${appId}`,
      catalogItemId: `cat-${appId}`,
      title: `game-${appId}`,
      buildVersion: "1",
      ...overrides,
    });
  });

/** Привязанный аккаунт Epic пользователя (`epic_accounts`); `sealed` тут не важен — тесты не ходят к Epic. */
const linkEpicAccount = (
  userId: string,
  overrides: Partial<typeof epicAccounts.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(epicAccounts).values({
      userId,
      accountId: `epic-acc-${userId}`,
      displayName: "Player",
      sealed: "irrelevant-for-this-test",
      refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
      state: "ok",
      ...overrides,
    });
  });

const sessionRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(sessions).where(eq(sessions.id, id));
    if (row === undefined) return yield* Effect.die(`no session ${id}`);
    return row;
  });

const jobs = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(installJobs)
      .orderBy(asc(installJobs.createdAt));
  });

const onlyJob = () =>
  Effect.gen(function* () {
    const all = yield* jobs();
    expect(all).toHaveLength(1);
    const [job] = all;
    if (job === undefined) return yield* Effect.die("no job");
    return job;
  });

/** Отчёт агента `workerId` (как его отдаёт хаб диспетчеру установок). */
const report = (workerId: string, agentReport: AgentReport): AgentHubEvent => ({
  _tag: "Report",
  workerId,
  report: agentReport,
});

/** Синхронизация библиотеки записала новую версию сборки `Live` игры. */
const setCatalogBuild = (appId: number, buildVersion: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(egsGames)
      .set({ buildVersion })
      .where(eq(egsGames.appId, appId));
  });

/** Отправленные команды установки (без StartSession). */
const installCommands = (fake: FakeHub) =>
  fake.sent.filter(
    (s) =>
      s.command._tag === "InstallGame" || s.command._tag === "CancelInstall",
  );

describe("egs scheduler: размещение, установка и запуск игр Epic Games Store", () => {
  it("egs session without a copy starts an EGS install and InstallGame carries appName and code", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "1" });
          yield* linkEpicAccount("u1", {
            accountId: "acc-1",
            displayName: "Hero",
          });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          like(job, {
            appId: EGS_APP,
            userId: "u1",
            state: "queued",
            workerId: "gs",
          });
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });
          // Нет копии — не требуется вход в Steam (это игра EGS, а не Steam).
          expect(fake.sent).toEqual([]);

          yield* dispatcher.tick(at(t0, 1));
          expect(installCommands(fake)).toEqual([
            {
              workerId: "gs",
              command: {
                _tag: "InstallGame",
                jobId: job.id,
                appId: EGS_APP,
                userId: "u1",
                profile: null,
                steamLogin: null,
                steamLoginTimeoutSeconds: 0,
                egs: {
                  appName: "mytown",
                  exchangeCode: Redacted.make("code-u1"),
                  update: false,
                },
              },
            },
          ]);
        }),
      { u1: "code-u1" },
    ));

  it("worker without Steam client is eligible for an egs game", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP);
          yield* linkEpicAccount("u1");
          // Клиент Steam не собран — обычную Steam-игру сервер бы не взял.
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
            steamClient: false,
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);

          const job = yield* onlyJob();
          like(job, { appId: EGS_APP, workerId: "gs" });
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });
        }),
      { u1: "code-u1" },
    ));

  it("worker of an agent without EGS support is not eligible for an egs game; a Steam game is still placed on it", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1", "u2");
          yield* seedEgsGame(EGS_APP);
          yield* linkEpicAccount("u1");
          // Агент старше EGS: про `egs` в StartSession/InstallGame он не знает
          // и принял бы такую команду за Steam-игру.
          yield* connectWorker(fake, "gs", 2, {
            roles: GAME_SERVER,
            egs: false,
          });
          yield* insertSession({
            id: "s-egs",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });
          yield* insertSession({
            id: "s-steam",
            userId: "u2",
            appId: 570,
            createdAt: at(t0, 1),
          });

          yield* Scheduler.tick(at(t0, 2));

          like(yield* sessionRow("s-egs"), {
            state: "queued",
            workerId: null,
            installJobId: null,
          });
          expect(yield* jobs()).toEqual([]);
          like(yield* sessionRow("s-steam"), {
            state: "starting",
            workerId: "gs",
          });
          expect(fake.sent.map((s) => [s.workerId, s.command._tag])).toEqual([
            ["gs", "StartSession"],
          ]);
        }),
      { u1: "code-u1" },
    ));

  it("queued EGS install job is not dispatched to an agent without EGS support; a Steam job on it still is", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const db = yield* Db;
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1", "u2");
          yield* seedEgsGame(EGS_APP);
          yield* linkEpicAccount("u1");
          yield* connectWorker(fake, "gs", 2, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s-egs",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });
          yield* insertSession({
            id: "s-steam",
            userId: "u2",
            appId: 570,
            createdAt: at(t0, 1),
          });
          yield* Scheduler.tick(at(t0, 2));
          const queued = yield* jobs();
          expect(queued.map((job) => job.appId)).toEqual([EGS_APP, 570]);

          // Агент сервера откатили на версию без EGS (переподключился со
          // старыми `versions`, без `egs`) — задача EGS уже стоит на нём.
          const { egs: _egs, ...oldVersions } = (yield* db
            .select({ versions: workers.versions })
            .from(workers)
            .where(eq(workers.id, "gs")))[0]!.versions!;
          yield* db
            .update(workers)
            .set({ versions: oldVersions })
            .where(eq(workers.id, "gs"));

          yield* dispatcher.tick(at(t0, 3));

          expect(
            installCommands(fake).map((s) =>
              s.command._tag === "InstallGame"
                ? s.command.appId
                : s.command._tag,
            ),
          ).toEqual([570]);
          const after = yield* jobs();
          like(
            after.find((job) => job.appId === EGS_APP)!,
            { state: "queued" },
          );
        }),
      { u1: "code-u1" },
    ));

  it("fresh copy → StartSession with egs fields, steamLogin null, no steamLoginResetAt", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "1" });
          yield* linkEpicAccount("u1", {
            accountId: "acc-1",
            displayName: "Hero",
          });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);

          like(yield* sessionRow("s1"), {
            state: "starting",
            workerId: "gs",
            slot: 0,
          });
          expect(fake.sent).toEqual([
            {
              workerId: "gs",
              command: {
                _tag: "StartSession",
                sessionId: "s1",
                userId: "u1",
                appId: EGS_APP,
                slot: 0,
                udpPort: 59000,
                profile: null,
                steamLogin: null,
                display: { width: 1920, height: 1080 },
                maxBitrateMbps: 40,
                egs: {
                  appName: "mytown",
                  accountId: "acc-1",
                  displayName: "Hero",
                  exchangeCode: Redacted.make("code-u1"),
                },
              },
            },
          ]);
          const sent = fake.sent[0]!;
          expect("steamLoginResetAt" in sent.command).toBe(false);
          expect("ownGame" in sent.command).toBe(false);
        }),
      { u1: "code-u1" },
    ));

  it("stale copy on an idle worker starts an update install (update: true)", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          // Версия у игры «2», на сервере стоит «1» — копия устарела.
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "2" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);

          const job = yield* onlyJob();
          like(job, { appId: EGS_APP, workerId: "gs", state: "queued" });
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });

          yield* dispatcher.tick(at(t0, 1));
          expect(installCommands(fake)).toEqual([
            {
              workerId: "gs",
              command: {
                _tag: "InstallGame",
                jobId: job.id,
                appId: EGS_APP,
                userId: "u1",
                profile: null,
                steamLogin: null,
                steamLoginTimeoutSeconds: 0,
                egs: {
                  appName: "mytown",
                  exchangeCode: Redacted.make("code-u1"),
                  update: true,
                },
              },
            },
          ]);
        }),
      { u1: "code-u1" },
    ));

  it("shared install of an egs game is a full install, never an update", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const db = yield* Db;
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "2" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 0, {
            roles: GAME_SERVER,
            library: [],
          });
          // Копия на диске сервера не в счёт: версия в хранилище ставится целиком.
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* db.insert(sharedRuntimes).values({
            appId: 1628350,
            buildId: "20",
            path: "runtimes/1628350/20",
            sizeBytes: 10,
            publishedAt: t0,
          });
          const jobId = yield* InstallRepo.createJob(
            "gs",
            EGS_APP,
            "u1",
            "2",
            "shared",
          );
          // Брошенную задачу диспетчер отменил бы: её ждёт сессия.
          yield* db.insert(sessions).values({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            state: "installing",
            installJobId: jobId,
          });

          yield* dispatcher.tick(t0);
          expect(installCommands(fake)).toEqual([
            {
              workerId: "gs",
              command: {
                _tag: "InstallGame",
                jobId,
                appId: EGS_APP,
                userId: "u1",
                profile: null,
                steamLogin: null,
                steamLoginTimeoutSeconds: 0,
                egs: {
                  appName: "mytown",
                  exchangeCode: Redacted.make("code-u1"),
                  update: false,
                },
                shared: { runtimes: ["runtimes/1628350/20"] },
              },
            },
          ]);
        }),
      { u1: "code-u1" },
    ));

  it("stale copy with a running session keeps the session queued and creates no job", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1", "u-busy");
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "2" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 2, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          // Сервер уже занят активной сессией этой же игры — обновление
          // (переустановка на него) не начинается, пока она идёт.
          yield* insertSession({
            id: "busy",
            userId: "u-busy",
            appId: EGS_APP,
            workerId: "gs",
            slot: 0,
            state: "playing",
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);

          like(yield* sessionRow("s1"), {
            state: "queued",
            installJobId: null,
          });
          expect(yield* jobs()).toEqual([]);
          expect(fake.sent).toEqual([]);
        }),
      { u1: "code-u1" },
    ));

  it("disabled switch fails the session with epicDisabledReason and makes no Epic call", () => {
    const calls = { count: 0 };
    return run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          // Настройка не включена — по умолчанию выключено (`EgsSettings.enabled: false`).
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP);
          yield* linkEpicAccount("u1");
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);

          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicDisabledReason,
          });
          expect(yield* jobs()).toEqual([]);
          expect(fake.sent).toEqual([]);
          expect(calls.count).toBe(0);
        }),
      { u1: "code-u1" },
      calls,
    );
  });

  it("relink or unlinked user fails the session with epicRelinkReason and makes no Epic call", () => {
    const calls = { count: 0 };
    return run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u-unlinked", "u-relink");
          yield* seedEgsGame(EGS_APP);
          // u-unlinked: нет строки epic_accounts вообще.
          yield* linkEpicAccount("u-relink", {
            accountId: "acc-relink",
            state: "relink",
          });
          yield* connectWorker(fake, "gs", 2, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u-unlinked",
            appId: EGS_APP,
            createdAt: t0,
          });
          yield* insertSession({
            id: "s2",
            userId: "u-relink",
            appId: EGS_APP,
            createdAt: at(t0, 1),
          });

          // Код обмена, которым сессия не должна воспользоваться: до него
          // дело не доходит — обе сессии проваливаются на предпроверке.
          yield* Scheduler.tick(t0);

          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicRelinkReason,
          });
          like(yield* sessionRow("s2"), {
            state: "failed",
            failReason: epicRelinkReason,
          });
          expect(yield* jobs()).toEqual([]);
          expect(fake.sent).toEqual([]);
          expect(calls.count).toBe(0);
        }),
      { "u-unlinked": "unused-code", "u-relink": "unused-code" },
      calls,
    );
  });

  it("blocked or third-party game fails with its reason", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          const reason = "Игру временно сняли с публикации";
          yield* seedEgsGame(EGS_APP, { blockedReason: reason });
          yield* linkEpicAccount("u1");
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);

          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: reason,
          });
          expect(yield* jobs()).toEqual([]);
          expect(fake.sent).toEqual([]);
        }),
      { u1: "code-u1" },
    ));

  it("exchange code failure fails the session once; the next tick does not retry", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          // Копия свежая — размещение дошло бы до старта сессии, если бы не
          // код обмена.
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          // u1 помечен «unavailable» — Epic временно недоступен (а не
          // отвязан/нужна новая привязка), значит причина — общая
          // `epicExchangeFailedReason` (отсутствие привязки/`relink`
          // уходят в `epicRelinkReason`, это отдельные тесты).
          yield* Scheduler.tick(t0);

          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          expect(fake.sent).toEqual([]);

          yield* Scheduler.tick(at(t0, 5));

          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          expect(fake.sent).toEqual([]);
        }),
      { u1: "unavailable" },
    ));

  it("install dispatch exchange failure fails the job with the user reason", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });

          // u1 помечен «unavailable» — обмен провалится при выдаче задачи
          // агенту по временной недоступности Epic, а не по отвязке (та
          // причина проверяется отдельным тестом ниже).
          yield* dispatcher.tick(at(t0, 1));

          like(yield* onlyJob(), {
            state: "failed",
            error: epicExchangeFailedReason,
          });
          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          expect(installCommands(fake)).toEqual([]);
        }),
      { u1: "unavailable" },
    ));

  it("hanging exchange code before StartSession times out in 10 s: session failed with epicExchangeFailedReason, no retry", () => {
    const calls = { count: 0 };
    return run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          // Epic не отвечает: проход заканчивается по общему сроку (10 с), а
          // не через 45 с запроса EpicClient и не никогда.
          const waited = yield* runUnderTestClock(Scheduler.tick(t0));
          expect(waited).toBeGreaterThanOrEqual(10);
          expect(waited).toBeLessThan(45);

          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          expect(fake.sent).toEqual([]);
          expect(calls.count).toBe(1);

          // Как `unavailable`: без повтора на следующем проходе.
          yield* Scheduler.tick(at(t0, 5));
          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          expect(calls.count).toBe(1);
        }),
      {},
      undefined,
      hangingEpicTokens(calls),
    );
  });

  it("hanging exchange code at install dispatch times out in 10 s: job failed with the user reason, no InstallGame", () => {
    const calls = { count: 0 };
    return run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });
          expect(calls.count).toBe(0);

          const waited = yield* runUnderTestClock(dispatcher.tick(at(t0, 1)));
          expect(waited).toBeGreaterThanOrEqual(10);
          expect(waited).toBeLessThan(45);

          like(yield* onlyJob(), {
            state: "failed",
            error: epicExchangeFailedReason,
          });
          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          expect(installCommands(fake)).toEqual([]);
          expect(calls.count).toBe(1);
        }),
      {},
      undefined,
      hangingEpicTokens(calls),
    );
  });

  it("install dispatch: account unlinked after queueing fails with epicRelinkReason, no InstallGame (Review Focus 3, I2)", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });

          // Игрок отвязал Epic уже после постановки задачи в очередь — в
          // фейке у u1 нет кода ⇒ `EpicTokenError.kind === "notLinked"`:
          // нужна новая привязка, а не временная недоступность Epic.
          yield* dispatcher.tick(at(t0, 1));

          like(yield* onlyJob(), { state: "failed", error: epicRelinkReason });
          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicRelinkReason,
          });
          expect(installCommands(fake)).toEqual([]);
        }),
      {},
    ));

  it("switch turned off after queueing fails the job at dispatch time with zero Epic calls (I1)", () => {
    const calls = { count: 0 };
    return run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });

          // Админ выключил EGS уже после того, как задача встала в очередь —
          // `InstallDispatcher.dispatch` читает настройку заново перед самой
          // отправкой: задача проваливается без единого обращения к Epic.
          yield* saveEgsSettings({ enabled: false });
          yield* dispatcher.tick(at(t0, 1));

          like(yield* onlyJob(), {
            state: "failed",
            error: epicDisabledReason,
          });
          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicDisabledReason,
          });
          expect(installCommands(fake)).toEqual([]);
          expect(calls.count).toBe(0);
        }),
      { u1: "code-u1" },
      calls,
    );
  });

  /** Второй appId EGS — отдельная игра, не связанная с `EGS_APP`. */
  const EGS_APP_2 = 1_800_000_322;

  /** Админ запросил отмену задачи (как пишет api); дублирует `install.test.ts`. */
  const requestCancel = (jobId: string, when: Date) =>
    Effect.gen(function* () {
      const db = yield* Db;
      yield* db
        .update(installJobs)
        .set({ cancelRequestedAt: when })
        .where(eq(installJobs.id, jobId));
    });

  it("a queued session of another EGS game still gets placed while this game's stale-copy job is cancelling (I3)", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1", "u2");
          // Версия у игры «2», на сервере стоит «1» — копия устарела.
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "2" });
          yield* seedEgsGame(EGS_APP_2, {
            appName: "other",
            buildVersion: "1",
          });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* linkEpicAccount("u2", { accountId: "acc-2" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: at(t0, -9),
          });

          yield* Scheduler.tick(t0);
          const jobA = yield* onlyJob();
          like(jobA, { appId: EGS_APP, state: "queued" });
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: jobA.id,
          });

          yield* requestCancel(jobA.id, at(t0, 1));

          // Другая игра EGS, сессия создана позже начала отмены — она не за
          // устаревающей копией `EGS_APP`, значит проверка `cancelling` её не
          // касается: ей заводится своя задача и она уходит в установку в
          // том же проходе, без затора за отменяемой игрой (Steam-путь — тест
          // «a queued session of another uninstalled game still goes to install…»
          // в `installs/install.test.ts`).
          yield* insertSession({
            id: "s2",
            userId: "u2",
            appId: EGS_APP_2,
            createdAt: at(t0, 2),
          });
          yield* Scheduler.tick(at(t0, 3));

          const allJobs = yield* jobs();
          expect(allJobs).toHaveLength(2);
          const jobB = allJobs.find((j) => j.appId === EGS_APP_2);
          if (jobB === undefined)
            return yield* Effect.die("expected a job for the second EGS app");
          like(jobB, { state: "queued", userId: "u2" });
          like(yield* sessionRow("s2"), {
            state: "installing",
            installJobId: jobB.id,
          });

          // Задачу и сессию первой игры прохождение второй не затронуло.
          like(
            allJobs.find((j) => j.appId === EGS_APP),
            { id: jobA.id, state: "queued" },
          );
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: jobA.id,
          });
        }),
      {},
    ));

  it("exchange failure fails only the job owner; the other waiter on the same job requeues (I4)", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1", "u2");
          yield* seedEgsGame(EGS_APP, { buildVersion: "1" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* linkEpicAccount("u2", { accountId: "acc-2" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          like(job, { appId: EGS_APP, userId: "u1", state: "queued" });
          like(yield* sessionRow("s1"), {
            state: "installing",
            installJobId: job.id,
          });

          // Вторая сессия (другой игрок) присоединяется к той же, ещё не
          // отправленной агенту задаче — у каждого свой аккаунт Epic, но
          // задача (и код обмена для неё) — общая, владельца.
          yield* insertSession({
            id: "s2",
            userId: "u2",
            appId: EGS_APP,
            createdAt: at(t0, 1),
          });
          yield* Scheduler.tick(at(t0, 2));
          like(yield* sessionRow("s2"), {
            state: "installing",
            installJobId: job.id,
          });
          expect(yield* jobs()).toHaveLength(1);

          // Код обмена владельца (u1) не прошёл — задача проваливается, но
          // это не касается чужого аккаунта: вторая сессия возвращается в
          // очередь (`requeueOthers`), а не проваливается вместе с ней.
          yield* dispatcher.tick(at(t0, 3));

          like(yield* onlyJob(), {
            state: "failed",
            error: epicExchangeFailedReason,
          });
          like(yield* sessionRow("s1"), {
            state: "failed",
            failReason: epicExchangeFailedReason,
          });
          like(yield* sessionRow("s2"), { state: "queued" });
          expect(installCommands(fake)).toEqual([]);
        }),
      { u1: "unavailable" },
    ));

  // Обновление поставило сборку новее той, что знает каталог (Epic выпустил
  // её после последней синхронизации): копия «устаревшей» не считается — она
  // поставлена под текущую версию каталога, и следующий запуск идёт без
  // повторного обновления (регрессия: обновление на каждый запуск, пока
  // синхронизация не перепишет `buildVersion`).
  it("update that installs a build newer than the catalog does not repeat on the next launch", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "2" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            appId: EGS_APP,
            createdAt: t0,
          });

          yield* Scheduler.tick(t0);
          const job = yield* onlyJob();
          yield* dispatcher.tick(at(t0, 1));
          yield* dispatcher.handle(
            report("gs", {
              _tag: "InstallFinished",
              jobId: job.id,
              sizeBytes: 10,
              buildId: "3",
            }),
            at(t0, 30),
          );
          like(yield* sessionRow("s1"), { state: "queued" });

          yield* Scheduler.tick(at(t0, 31));

          like(yield* sessionRow("s1"), { state: "starting", workerId: "gs" });
          like(yield* onlyJob(), { id: job.id, state: "done" });
        }),
      { u1: "code-u1" },
    ));

  it("a newer build found by a later sync triggers exactly one update", () =>
    run(
      (fake) =>
        Effect.gen(function* () {
          const t0 = new Date();
          const dispatcher = yield* InstallDispatcher;
          yield* saveEgsSettings({ enabled: true });
          yield* seedUsers("u1");
          yield* seedEgsGame(EGS_APP, { appName: "mytown", buildVersion: "2" });
          yield* linkEpicAccount("u1", { accountId: "acc-1" });
          yield* connectWorker(fake, "gs", 1, {
            roles: GAME_SERVER,
            library: [],
          });
          yield* installOn("gs", EGS_APP, { buildId: "1" });

          /** Сессия `id` в момент `t`: запуск, (обновление — если нужно), итог, конец сессии. */
          const launch = (id: string, t: Date, installedBuild: string) =>
            Effect.gen(function* () {
              yield* insertSession({
                id,
                userId: "u1",
                appId: EGS_APP,
                createdAt: t,
              });
              yield* Scheduler.tick(t);
              const row = yield* sessionRow(id);
              if (row.state === "installing") {
                yield* dispatcher.tick(at(t, 1));
                yield* dispatcher.handle(
                  report("gs", {
                    _tag: "InstallFinished",
                    jobId: row.installJobId!,
                    sizeBytes: 10,
                    buildId: installedBuild,
                  }),
                  at(t, 2),
                );
                yield* Scheduler.tick(at(t, 3));
              }
              like(yield* sessionRow(id), {
                state: "starting",
                workerId: "gs",
              });
              const db = yield* Db;
              yield* db
                .update(sessions)
                .set({ state: "ended", slot: null })
                .where(eq(sessions.id, id));
            });

          // Обновление поставило «3» при каталоге «2».
          yield* launch("s1", t0, "3");
          expect(yield* jobs()).toHaveLength(1);
          // Повторный запуск — без обновления.
          yield* launch("s2", at(t0, 10), "unused");
          expect(yield* jobs()).toHaveLength(1);
          // Синхронизация увидела ту же «3» — копия свежая.
          yield* setCatalogBuild(EGS_APP, "3");
          yield* launch("s3", at(t0, 20), "unused");
          expect(yield* jobs()).toHaveLength(1);
          // Синхронизация нашла новую «4» — ровно одно обновление.
          yield* setCatalogBuild(EGS_APP, "4");
          yield* launch("s4", at(t0, 30), "4");
          expect(yield* jobs()).toHaveLength(2);
          yield* launch("s5", at(t0, 40), "unused");
          expect(yield* jobs()).toHaveLength(2);
        }),
      { u1: "code-u1" },
    ));
});
