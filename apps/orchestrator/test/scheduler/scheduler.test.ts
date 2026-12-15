// Планировщик с классами воркеров, требованиями к железу и библиотекой игр
// у каждого сервера.
import { describe, expect, it } from "bun:test";
import {
  cloudServers,
  Db,
  gameRequirements,
  games,
  installJobs,
  loadCloudStatus,
  ownGames,
  regions,
  saveCloudSettings,
  saveCloudStatus,
  sessions,
  tariffGrants,
  tariffs,
  user,
  userStreamSettings,
  workerBusy,
  workerClasses,
} from "@cg/db";
import type {
  CloudProviderStatus,
  CloudSettings,
  WorkerHardware,
} from "@cg/rpc";
import { defaultCloudSettings, STREAM_ACCESS_CAPABILITY } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect, Redacted } from "effect";
import * as InstallRepo from "../../src/installs/InstallRepo";
import * as Scheduler from "../../src/scheduler/Scheduler";
import { SessionRunner } from "../../src/sessions/SessionRunner";
import { SteamLoginSeeds } from "../../src/steamLogin/SteamLoginSeeds";
import {
  at,
  connectWorker,
  type FakeHub,
  insertSession,
  installOn,
  like,
  makeFakeSelectel,
  run,
  seedUsers,
} from "../support";

const GiB = 1024 ** 3;

/** Железо с одной картой и без дисков (не важны для `fitsRequirements`). */
const hardware = (opts: {
  readonly vramBytes: number;
  readonly ramBytes: number;
  readonly cpuThreads: number;
}): WorkerHardware => ({
  cpuModel: "Test CPU",
  cpuCores: Math.max(1, Math.floor(opts.cpuThreads / 2)),
  cpuThreads: opts.cpuThreads,
  memoryBytes: opts.ramBytes,
  gpus: [{ name: "Test GPU", memoryBytes: opts.vramBytes }],
  disks: [],
});

const sessionRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(sessions).where(eq(sessions.id, id));
    if (row === undefined) return yield* Effect.die(`no session ${id}`);
    return row;
  });

/** Строка `games` Steam-игры `appId` (в библиотеки серверов её кладёт `installOn`). */
const seedGame = (appId: number, name: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(games).values({ appId, name }).onConflictDoNothing();
  });

/** Все задачи установки (по времени создания не сортируем — в тестах их ≤ 1). */
const installJobRows = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.select().from(installJobs);
  });

/** Steam-игра, которой по умолчанию нет ни в одной библиотеке. */
const PORTAL = 400;

/**
 * Воркер `workerId` — облачный сервер (строка `cloud_servers` в `ready`,
 * `cloudWorkerIds`).
 */
const cloudServer = (workerId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(cloudServers).values({
      name: `sel-${workerId}`,
      state: "ready",
      imageId: "img-1",
      flavorId: "3101",
      workerId,
    });
  });

/**
 * Portal стоит только на w1, и его единственный слот занят (`s-busy`); w2 —
 * свободный сервер с ролью `gamestore` без Portal (Dota 2 там есть). `s1` —
 * сессия Portal в очереди.
 */
const busyPortalSetup = (fake: FakeHub, t0: Date) =>
  Effect.gen(function* () {
    yield* seedUsers("u-busy", "u1");
    yield* seedGame(PORTAL, "Portal");
    yield* connectWorker(fake, "w1", 1, {
      roles: ["worker", "gamestore"],
      library: [570, PORTAL],
    });
    yield* connectWorker(fake, "w2", 1, { roles: ["worker", "gamestore"] });
    yield* insertSession({
      id: "s-busy",
      userId: "u-busy",
      state: "playing",
      workerId: "w1",
      slot: 0,
    });
    yield* insertSession({
      id: "s1",
      userId: "u1",
      appId: PORTAL,
      createdAt: at(t0, -5),
    });
  });

/** Требования к железу игры (минимумы на слот). */
const setRequirements = (
  appId: number,
  req: { minVramBytes: number; minRamBytes: number; minCpuThreads: number },
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(gameRequirements)
      .values({ appId, updatedBy: null, ...req });
  });

/** appId своей игры вне диапазона Steam (SoH). */
const OWN_APP_ID = 1_900_000_001;

/**
 * Строка `games`/`own_games` своей игры (слаг и версия SoH) + требования
 * с нулями (не мешают проверке пакета/публикации).
 * `published` по умолчанию `false`, как в таблице.
 */
const seedOwnGame = (opts: { readonly published?: boolean } = {}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(games)
      .values({ appId: OWN_APP_ID, name: "SoH" })
      .onConflictDoNothing();
    yield* db.insert(ownGames).values({
      appId: OWN_APP_ID,
      slug: "soh",
      version: "9.3.1-1",
      published: opts.published ?? false,
    });
    yield* db.insert(gameRequirements).values({
      appId: OWN_APP_ID,
      minVramBytes: 0,
      minRamBytes: 0,
      minCpuThreads: 0,
      updatedBy: null,
    });
  });

describe("scheduler: classes and hardware requirements", () => {
  it("worker without class gets no session", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, { classRank: null });
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        expect((yield* sessionRow("s1")).state).toBe("queued");
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("session goes to strongest allowed class first", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w-weak", 1, { classRank: 1 });
        yield* connectWorker(fake, "w-strong", 1, { classRank: 2 });
        // Требования с нулями — порядок проверяем через `fitsRequirements`,
        // а не через правило «только сильнейший класс».
        yield* setRequirements(570, {
          minVramBytes: 0,
          minRamBytes: 0,
          minCpuThreads: 0,
        });
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w-strong",
          slot: 0,
        });
      }),
    ));

  it("requirements above worker per-slot hardware keep session queued", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          hardware: hardware({
            vramBytes: 4 * GiB,
            ramBytes: 16 * GiB,
            cpuThreads: 8,
          }),
        });
        yield* setRequirements(570, {
          minVramBytes: 6 * GiB,
          minRamBytes: 0,
          minCpuThreads: 0,
        });
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        expect((yield* sessionRow("s1")).state).toBe("queued");
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("game without requirements waits for strongest class", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-busy", "u1");
        yield* connectWorker(fake, "w-weak", 1, { classRank: 1 });
        yield* connectWorker(fake, "w-strong", 1, { classRank: 2 });
        // w-strong занят — игра без данных о требованиях не уходит на w-weak.
        yield* insertSession({
          id: "s-busy",
          userId: "u-busy",
          state: "playing",
          workerId: "w-strong",
          slot: 0,
        });
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "queued",
          workerId: null,
          slot: null,
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("old unplaceable session does not block a newer one", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-old", "u-new");
        yield* seedGame(730, "Heavy Game");
        yield* connectWorker(fake, "w-weak", 1, {
          hardware: hardware({
            vramBytes: 4 * GiB,
            ramBytes: 16 * GiB,
            cpuThreads: 8,
          }),
          library: [570, 730],
        });
        yield* setRequirements(730, {
          minVramBytes: 8 * GiB,
          minRamBytes: 0,
          minCpuThreads: 0,
        });
        const db = yield* Db;
        yield* db.insert(sessions).values({
          id: "s-old",
          userId: "u-old",
          appId: 730,
          createdAt: at(t0, -10),
        });
        yield* insertSession({
          id: "s-new",
          userId: "u-new",
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s-new"), {
          state: "starting",
          workerId: "w-weak",
          slot: 0,
        });
        like(yield* sessionRow("s-old"), {
          state: "queued",
          workerId: null,
          slot: null,
        });
      }),
    ));
});

describe("scheduler: tariff queue priority (спека 2026-11-10 §5)", () => {
  it("higher queue_priority is placed first even if newer", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-old", "u-vip");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          createdAt: at(t0, -60),
        });
        yield* insertSession({
          id: "s-vip",
          userId: "u-vip",
          createdAt: at(t0, -5),
          queuePriority: 10,
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s-vip"), {
          state: "starting",
          workerId: "w1",
          slot: 0,
        });
        like(yield* sessionRow("s-old"), { state: "queued", workerId: null });
      }),
    ));

  it("equal priority and created_at: tie broken by id, like rankQueue", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-b", "u-a");
        yield* connectWorker(fake, "w1", 1);
        // «b» вставлена первой — без сортировки по id Postgres отдал бы её.
        yield* insertSession({
          id: "s-b",
          userId: "u-b",
          createdAt: at(t0, -10),
        });
        yield* insertSession({
          id: "s-a",
          userId: "u-a",
          createdAt: at(t0, -10),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s-a"), { state: "starting", workerId: "w1" });
        like(yield* sessionRow("s-b"), { state: "queued", workerId: null });
      }),
    ));
});

describe("scheduler: game library of each server (спека 2026-11-09 §5)", () => {
  it("places on the worker that has the game", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        yield* connectWorker(fake, "w1", 1, { roles: ["worker", "gamestore"] });
        yield* connectWorker(fake, "w2", 1, {
          roles: ["worker", "gamestore"],
          library: [PORTAL],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w2",
          slot: 0,
        });
        expect(yield* installJobRows()).toEqual([]);
      }),
    ));

  it("installs on a worker with a free slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-busy", "u1");
        yield* seedGame(PORTAL, "Portal");
        yield* connectWorker(fake, "w1", 1, { roles: ["worker", "gamestore"] });
        yield* connectWorker(fake, "w2", 1, { roles: ["worker", "gamestore"] });
        // Единственный слот w1 занят — Portal ставится на w2, где сессия
        // сможет запуститься сразу после установки.
        yield* insertSession({
          id: "s-busy",
          userId: "u-busy",
          state: "playing",
          workerId: "w1",
          slot: 0,
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const [job, ...rest] = yield* installJobRows();
        expect(rest).toEqual([]);
        like(job, {
          appId: PORTAL,
          userId: "u1",
          workerId: "w2",
          state: "queued",
        });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: job?.id ?? "",
          workerId: null,
          slot: null,
        });
      }),
    ));

  it("installs on the first gamestore worker when every slot is busy", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-busy", "u1");
        yield* seedGame(PORTAL, "Portal");
        // w0 без роли gamestore ставить не может; w1 — первый из годных.
        yield* connectWorker(fake, "w0", 1);
        yield* connectWorker(fake, "w1", 0, { roles: ["worker", "gamestore"] });
        yield* connectWorker(fake, "w2", 0, { roles: ["worker", "gamestore"] });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const [job] = yield* installJobRows();
        like(job, { appId: PORTAL, workerId: "w1", state: "queued" });
        like(yield* sessionRow("s1"), { state: "installing" });
      }),
    ));

  it("installs a second copy on a free worker with a reserved slot when the game is only on a busy one", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* busyPortalSetup(fake, t0);

        yield* Scheduler.tick(t0);

        // Portal стоит на занятом w1 — качаем копию на свободный w2 и держим
        // за сессией его слот 0.
        const [job, ...rest] = yield* installJobRows();
        expect(rest).toEqual([]);
        like(job, { appId: PORTAL, userId: "u1", workerId: "w2" });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: job?.id ?? "",
          workerId: null,
          slot: null,
          reservedWorkerId: "w2",
          reservedSlot: 0,
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("reserved slot is not given to another queued session", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* busyPortalSetup(fake, t0);
        yield* seedUsers("u2");
        // Dota 2 стоит и на w2 — но его единственный слот за s1.
        yield* insertSession({ id: "s2", userId: "u2", createdAt: at(t0, -1) });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "installing",
          reservedWorkerId: "w2",
        });
        like(yield* sessionRow("s2"), {
          state: "queued",
          workerId: null,
          installJobId: null,
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("after install the session starts on its reserved slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* busyPortalSetup(fake, t0);
        yield* Scheduler.tick(t0);
        const [job] = yield* installJobRows();

        // Сервер с игрой освободился раньше конца установки — место не меняем.
        yield* db
          .update(sessions)
          .set({ state: "ended", slotReleasedAt: at(t0, 5) })
          .where(eq(sessions.id, "s-busy"));
        yield* Scheduler.tick(at(t0, 6));
        like(yield* sessionRow("s1"), { state: "installing" });

        yield* InstallRepo.finish(
          "w2",
          job!.id,
          { sizeBytes: 1, buildId: "1" },
          at(t0, 10),
        );
        like(yield* sessionRow("s1"), { state: "queued" });
        yield* Scheduler.tick(at(t0, 12));

        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w2",
          slot: 0,
          reservedWorkerId: null,
          reservedSlot: null,
        });
      }),
    ));

  it("cancelled session frees its reservation", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        const runner = yield* SessionRunner;
        yield* busyPortalSetup(fake, t0);
        yield* Scheduler.tick(t0);
        const [job] = yield* installJobRows();

        yield* db
          .update(sessions)
          .set({ stopRequestedAt: at(t0, 5) })
          .where(eq(sessions.id, "s1"));
        yield* runner.tick(at(t0, 5));
        like(yield* sessionRow("s1"), { state: "ended" });

        // Задача ещё идёт — сервер занят ею; кончилась — свободен.
        expect(yield* workerBusy("w2")).toBe(true);
        yield* InstallRepo.finish(
          "w2",
          job!.id,
          { sizeBytes: 1, buildId: "1" },
          at(t0, 10),
        );
        expect(yield* workerBusy("w2")).toBe(false);

        // Резерв ушедшей сессии больше не держит слот.
        yield* seedUsers("u2");
        yield* insertSession({
          id: "s2",
          userId: "u2",
          appId: PORTAL,
          createdAt: at(t0, 11),
        });
        yield* Scheduler.tick(at(t0, 12));
        like(yield* sessionRow("s2"), {
          state: "starting",
          workerId: "w2",
          slot: 0,
        });
      }),
    ));

  it("prefers own worker with the game over a cloud one", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        // По id облачный шёл бы первым — но свой сервер выбирается раньше.
        yield* connectWorker(fake, "a-cloud", 1, {
          roles: ["worker", "gamestore"],
          library: [PORTAL],
        });
        yield* cloudServer("a-cloud");
        yield* connectWorker(fake, "z-own", 1, {
          roles: ["worker", "gamestore"],
          library: [PORTAL],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), { state: "starting", workerId: "z-own" });
      }),
    ));

  it("prefers a free cloud worker for a new copy", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        // По id свой шёл бы первым — но новую копию ставим на облачный.
        yield* connectWorker(fake, "a-own", 1, {
          roles: ["worker", "gamestore"],
        });
        yield* connectWorker(fake, "z-cloud", 1, {
          roles: ["worker", "gamestore"],
        });
        yield* cloudServer("z-cloud");
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const [job] = yield* installJobRows();
        like(job, { appId: PORTAL, workerId: "z-cloud" });
        like(yield* sessionRow("s1"), {
          state: "installing",
          reservedWorkerId: "z-cloud",
          reservedSlot: 0,
        });
      }),
    ));

  it("installs on an eligible worker when the game is only on an offline server", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        // Dota 2 стоит на `LIBRARY_FIXTURE_WORKER` (`seedUsers`), но его нет
        // на связи — для этой сессии игра не стоит нигде.
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          roles: ["worker", "gamestore"],
          library: [],
        });
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        const [job] = yield* installJobRows();
        like(job, { appId: 570, workerId: "w1", state: "queued" });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: job?.id ?? "",
        });
      }),
    ));

  it("joins the active install on another eligible worker", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u-busy", "u-first", "u1");
        yield* seedGame(PORTAL, "Portal");
        yield* connectWorker(fake, "w1", 1, { roles: ["worker", "gamestore"] });
        yield* connectWorker(fake, "w2", 1, { roles: ["worker", "gamestore"] });
        // Portal уже ставится на w2 для s-first (его слот — резерв s-first),
        // w1 занят игрой: свободного места без игры нет — присоединяемся к
        // идущей задаче без резерва.
        yield* insertSession({
          id: "s-busy",
          userId: "u-busy",
          state: "playing",
          workerId: "w1",
          slot: 0,
        });
        yield* db.insert(installJobs).values({
          id: "job-w2",
          appId: PORTAL,
          userId: "u-first",
          workerId: "w2",
          state: "running",
        });
        yield* db.insert(sessions).values({
          id: "s-first",
          userId: "u-first",
          appId: PORTAL,
          state: "installing",
          installJobId: "job-w2",
          reservedWorkerId: "w2",
          reservedSlot: 0,
          createdAt: at(t0, -9),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        expect((yield* installJobRows()).map((j) => j.id)).toEqual(["job-w2"]);
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: "job-w2",
          reservedWorkerId: null,
          reservedSlot: null,
        });
      }),
    ));

  /**
   * Единственный `gamestore` занят игрой, в очереди сессия Portal; облако
   * включено (максимум 2, живых нет), настройки и статус — как в `cloud`.
   * Возвращает, что стало с сессией: ждёт облачный сервер (`queued`) или
   * ставится на занятый (`installing`).
   */
  const busyGamestoreWithCloud = (
    fake: FakeHub,
    cloud: {
      readonly settings?: Partial<CloudSettings>;
      readonly status?: Partial<CloudProviderStatus>;
    } = {},
  ) =>
    Effect.gen(function* () {
      const db = yield* Db;
      const t0 = new Date();
      yield* seedUsers("u-wc1", "u-wc2");
      yield* seedGame(PORTAL, "Portal");
      const [cls] = yield* db
        .insert(workerClasses)
        .values({ name: "RTX 4090", rank: 5 })
        .returning({ id: workerClasses.id });
      const [region] = yield* db
        .insert(regions)
        .values({ code: "msk", name: "Москва" })
        .returning({ id: regions.id });
      yield* saveCloudSettings({
        ...defaultCloudSettings,
        enabled: true,
        maxServers: 2,
        imageId: "img-1",
        classId: cls!.id,
        regionId: region!.id,
        ...cloud.settings,
      });
      const status = yield* loadCloudStatus;
      yield* saveCloudStatus({ ...status, ...cloud.status });
      yield* connectWorker(fake, "w1", 1, {
        roles: ["worker", "gamestore"],
      });
      yield* insertSession({
        id: "s-wc-busy",
        userId: "u-wc1",
        state: "playing",
        workerId: "w1",
        slot: 0,
      });
      yield* insertSession({
        id: "s-wc",
        userId: "u-wc2",
        appId: PORTAL,
        createdAt: at(t0, -5),
      });

      yield* Scheduler.tick(t0);

      const session = yield* sessionRow("s-wc");
      expect(session.reservedWorkerId).toBeNull();
      return session.state;
    });

  it("waits for a cloud server instead of installing on a busy one when the cloud can grow", () =>
    run((fake) =>
      Effect.gen(function* () {
        const state = yield* busyGamestoreWithCloud(fake).pipe(
          Effect.provide(makeFakeSelectel().layer),
        );
        // Облако может вырасти — сессия ждёт в очереди, не кладём на занятый gamestore.
        expect(state).toBe("queued");
        expect(yield* installJobRows()).toEqual([]);
      }),
    ));

  // Облако, которое сейчас сервер не создаст, не держит игрока в очереди —
  // игра ставится на занятый `gamestore`.
  it("installs on a busy gamestore when Selectel credentials are missing", () =>
    run((fake) =>
      Effect.gen(function* () {
        // `run` даёт Selectel без учётных данных.
        expect(yield* busyGamestoreWithCloud(fake)).toBe("installing");
      }),
    ));

  it("installs on a busy gamestore while cloud creation is paused", () =>
    run((fake) =>
      Effect.gen(function* () {
        const pausedUntil = new Date(Date.now() + 60_000).toISOString();
        const state = yield* busyGamestoreWithCloud(fake, {
          status: {
            pausedUntil,
            error: "Quota exceeded",
            errorKind: "capacity",
          },
        }).pipe(Effect.provide(makeFakeSelectel().layer));
        expect(state).toBe("installing");
      }),
    ));

  it("installs on a busy gamestore after a Selectel auth error", () =>
    run((fake) =>
      Effect.gen(function* () {
        const state = yield* busyGamestoreWithCloud(fake, {
          status: { error: "Selectel: не авторизован", errorKind: "auth" },
        }).pipe(Effect.provide(makeFakeSelectel().layer));
        expect(state).toBe("installing");
      }),
    ));

  it("installs on a busy gamestore when the cloud has no disk image", () =>
    run((fake) =>
      Effect.gen(function* () {
        const state = yield* busyGamestoreWithCloud(fake, {
          settings: { imageId: "" },
        }).pipe(Effect.provide(makeFakeSelectel().layer));
        expect(state).toBe("installing");
      }),
    ));

  it("installs on a busy gamestore when the cloud is at its maximum", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-mc1", "u-mc2");
        yield* seedGame(PORTAL, "Portal");
        // Облако включено, максимум 1 сервер, но уже 1 живой — не может вырасти.
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          enabled: true,
          maxServers: 1,
        });
        // Единственный gamestore занят, но он облачный.
        yield* connectWorker(fake, "w-cloud", 1, {
          roles: ["worker", "gamestore"],
        });
        yield* cloudServer("w-cloud");
        yield* insertSession({
          id: "s-mc-busy",
          userId: "u-mc1",
          state: "playing",
          workerId: "w-cloud",
          slot: 0,
        });
        yield* insertSession({
          id: "s-mc",
          userId: "u-mc2",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        // Облако на максимуме — устанавливаем на занятый без резерва.
        const [job] = yield* installJobRows();
        like(job, { appId: PORTAL, workerId: "w-cloud", state: "queued" });
        like(yield* sessionRow("s-mc"), {
          state: "installing",
          installJobId: job?.id ?? "",
          reservedWorkerId: null,
          reservedSlot: null,
        });
      }),
    ));

  it("does not install over a deletion on the same worker", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        yield* connectWorker(fake, "w1", 1, { roles: ["worker", "gamestore"] });
        yield* installOn("w1", PORTAL, { deletingAt: at(t0, -1) });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        // Portal на w1 удаляется: не запускаем и не ставим туда же — ждём.
        like(yield* sessionRow("s1"), { state: "queued", installJobId: null });
        expect(yield* installJobRows()).toEqual([]);

        // Появился второй сервер — ставим туда.
        yield* connectWorker(fake, "w2", 1, { roles: ["worker", "gamestore"] });
        yield* Scheduler.tick(at(t0, 2));
        const [job] = yield* installJobRows();
        like(job, { appId: PORTAL, workerId: "w2" });
      }),
    ));

  it("skips workers without a Steam client template", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        // У w1 игра стоит, но шаблон клиента Steam не собран.
        yield* connectWorker(fake, "w1", 1, {
          roles: ["worker", "gamestore"],
          steamClient: false,
        });
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);
        like(yield* sessionRow("s1"), { state: "queued", installJobId: null });
        expect(yield* installJobRows()).toEqual([]);

        yield* connectWorker(fake, "w2", 1);
        yield* Scheduler.tick(at(t0, 2));
        like(yield* sessionRow("s1"), { state: "starting", workerId: "w2" });
      }),
    ));
});

describe("scheduler: own games (спека 2026-11-03 «Свои игры»)", () => {
  it("own game session is placed on worker with the package with ownGame and no Steam login", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedOwnGame({ published: true });
        yield* connectWorker(fake, "w1", 1, {
          ownGames: [{ slug: "soh", version: "9.3.1-1" }],
        });
        // Посеянный вход Steam и пометка его сброса не должны понадобиться
        // своей игре — ни прочитаны, ни стёрты.
        const db = yield* Db;
        yield* db
          .update(user)
          .set({ steamLoginResetAt: at(t0, -60) })
          .where(eq(user.id, "u1"));
        const seeds = yield* SteamLoginSeeds;
        yield* seeds.put("u1", {
          accountName: Redacted.make("acc"),
          steamId: "76561198000000000",
          refreshToken: Redacted.make("rt"),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w1",
          slot: 0,
        });
        expect(fake.sent).toHaveLength(1);
        const sent = fake.sent[0]!;
        expect(sent.workerId).toBe("w1");
        like(sent.command, {
          _tag: "StartSession",
          sessionId: "s1",
          userId: "u1",
          appId: OWN_APP_ID,
          slot: 0,
          ownGame: { slug: "soh", version: "9.3.1-1" },
          steamLogin: null,
        });
        expect("steamLoginResetAt" in sent.command).toBe(false);
        // Посеянный вход остался — своя игра его не трогала (не читала, не чистила).
        expect(yield* seeds.get("u1")).not.toBeNull();
      }),
    ));

  it("own game without a package waits, never installs", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedOwnGame({ published: true });
        yield* connectWorker(fake, "w1", 1); // без ownGames — пакета нет
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "queued",
          workerId: null,
          slot: null,
        });
        expect(fake.sent).toEqual([]);
        const db = yield* Db;
        expect(yield* db.select().from(installJobs)).toEqual([]);
      }),
    ));

  it("own game hidden while queued stays queued, never installs", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedOwnGame({ published: false });
        yield* connectWorker(fake, "w1", 1, {
          ownGames: [{ slug: "soh", version: "9.3.1-1" }],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "queued",
          workerId: null,
          slot: null,
        });
        expect(fake.sent).toEqual([]);
        const db = yield* Db;
        expect(yield* db.select().from(installJobs)).toEqual([]);
      }),
    ));
});

/** Роль `admin` пользователю `userId` (роль читается на момент размещения). */
const makeAdmin = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.update(user).set({ role: "admin" }).where(eq(user.id, userId));
  });

describe("scheduler: unpublished own games and admins", () => {
  it("admin's session on an unpublished game is placed, player's waits", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-player", "u-admin");
        yield* makeAdmin("u-admin");
        yield* seedOwnGame({ published: false });
        yield* connectWorker(fake, "w1", 2, {
          ownGames: [{ slug: "soh", version: "9.3.1-1" }],
        });
        // Игрок раньше в очереди: пропусти его условие очереди — он занял бы слот 0.
        yield* insertSession({
          id: "s-player",
          userId: "u-player",
          appId: OWN_APP_ID,
          createdAt: at(t0, -10),
        });
        yield* insertSession({
          id: "s-admin",
          userId: "u-admin",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s-admin"), {
          state: "starting",
          workerId: "w1",
          slot: 0,
        });
        like(yield* sessionRow("s-player"), {
          state: "queued",
          workerId: null,
          slot: null,
        });
        expect(fake.sent).toHaveLength(1);
        like(fake.sent[0]!.command, {
          _tag: "StartSession",
          sessionId: "s-admin",
          ownGame: { slug: "soh", version: "9.3.1-1" },
        });
      }),
    ));

  it("game unpublished while a player is queued does not start for them", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedOwnGame({ published: true });
        yield* connectWorker(fake, "w1", 1, {
          ownGames: [{ slug: "soh", version: "9.3.1-1" }],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ published: false })
          .where(eq(ownGames.appId, OWN_APP_ID));

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), { state: "queued", workerId: null });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("admin who lost the role while queued waits", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedOwnGame({ published: false });
        yield* connectWorker(fake, "w1", 1, {
          ownGames: [{ slug: "soh", version: "9.3.1-1" }],
        });
        // Сессию поставили, пока роль была; к размещению роль уже снята.
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), { state: "queued", workerId: null });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("game being deleted does not start even for an admin", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-admin");
        yield* makeAdmin("u-admin");
        yield* seedOwnGame({ published: true });
        yield* connectWorker(fake, "w1", 1, {
          ownGames: [{ slug: "soh", version: "9.3.1-1" }],
        });
        const db = yield* Db;
        yield* db
          .update(ownGames)
          .set({ deletingAt: at(t0, -60) })
          .where(eq(ownGames.appId, OWN_APP_ID));
        yield* insertSession({
          id: "s1",
          userId: "u-admin",
          appId: OWN_APP_ID,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), { state: "queued", workerId: null });
        expect(fake.sent).toEqual([]);
        expect(yield* db.select().from(installJobs)).toEqual([]);
      }),
    ));
});

/** Выдаёт тариф `tariffId` пользователю `userId` бессрочно, с `startsAt` в прошлом. */
const grantTariff = (userId: string, tariffId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(tariffGrants).values({
      id: `g-${userId}-${tariffId}`,
      userId,
      tariffId,
      startsAt: new Date("2026-01-01T00:00:00Z"),
      endsAt: null,
    });
  });

describe("scheduler: tariff limits (Task 8)", () => {
  it("StartSession carries maxBitrateMbps of the tariff", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u1");
        yield* db
          .insert(tariffs)
          .values({ id: "t-20mbps", name: "20 Мбит/с", maxBitrateMbps: 20 });
        yield* grantTariff("u1", "t-20mbps");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        const sent = fake.sent[0]!;
        expect(sent.command._tag).toBe("StartSession");
        expect(
          sent.command._tag === "StartSession"
            ? sent.command.maxBitrateMbps
            : undefined,
        ).toBe(20);
      }),
    ));

  it("display is capped by tariff", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u1");
        yield* db
          .insert(tariffs)
          .values({ id: "t-720p", name: "720p", maxResolution: "720p" });
        yield* grantTariff("u1", "t-720p");
        // Ручной режим, 1440p — тариф позволяет только 720p.
        yield* db.insert(userStreamSettings).values({
          userId: "u1",
          value: {
            quality: "manual",
            bitrateMbps: 10,
            resolution: "1440p",
            debug: "off",
            menuTourSeen: true,
          },
        });
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);

        const sent = fake.sent[0]!;
        expect(
          sent.command._tag === "StartSession" ? sent.command.display : null,
        ).toEqual({ width: 1280, height: 720 });
      }),
    ));
});

describe("scheduler: StartSession streamToken (задача «Ссылка на сессию»)", () => {
  it("StartSession carries streamToken only to an agent with the stream-access capability", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          capabilities: [STREAM_ACCESS_CAPABILITY],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          createdAt: at(t0, -5),
          streamToken: "owner-token",
        });

        yield* Scheduler.tick(t0);

        const sent = fake.sent[0]!;
        expect(sent.command._tag).toBe("StartSession");
        expect(
          sent.command._tag === "StartSession"
            ? Redacted.value(sent.command.streamToken!)
            : undefined,
        ).toBe("owner-token");
      }),
    ));

  it("an agent without the capability and a session without stream_token get no streamToken field", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        // Старый агент: вообще без списка способностей.
        yield* connectWorker(fake, "w-old", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          createdAt: at(t0, -5),
          streamToken: "owner-token",
        });

        yield* Scheduler.tick(t0);

        expect("streamToken" in fake.sent[0]!.command).toBe(false);

        fake.sent.length = 0;
        // Агент со способностью, но сессия без ссылки (`stream_token` не записан).
        yield* connectWorker(fake, "w-new", 1, {
          capabilities: [STREAM_ACCESS_CAPABILITY],
        });
        yield* insertSession({
          id: "s2",
          userId: "u2",
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(at(t0, 1));

        const sent = fake.sent.find(
          (s) =>
            s.command._tag === "StartSession" && s.command.sessionId === "s2",
        );
        expect(sent).toBeDefined();
        expect("streamToken" in sent!.command).toBe(false);
      }),
    ));
});
