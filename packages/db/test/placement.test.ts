import { describe, expect, it } from "bun:test";
import {
  defaultCloudSettings,
  type CloudSettings,
  type WorkerHardware,
  type WorkerStats,
  type WorkerVersions,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  cloudServers,
  Db,
  games,
  gameRequirements,
  ownGames,
  workerClasses,
  workers,
  type Database,
  saveCloudSettings,
  saveCloudStatus,
} from "../src/index";
import {
  allowedClasses,
  cloudCanServe,
  eligibleWorkers,
  fitsRequirements,
  gameAvailable,
  WORKER_RECENT_MS,
} from "../src/placement";
import { DbTest, seedOwnGame } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const GiB = 1024 ** 3;

/** Без собранного клиента Steam Steam-игры воркеру не годятся, поэтому фикстуры его имеют. */
const steamClientVersions: WorkerVersions = {
  agentCommit: "test",
  sessionImage: "cg-session:test",
  driver: null,
  steamClientBuiltAt: "2026-11-01T00:00:00.000Z",
};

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

describe("fitsRequirements", () => {
  it("8 GiB VRAM card with 2 slots fails 6 GiB requirement", () => {
    const hw = hardware({
      vramBytes: 8 * GiB,
      ramBytes: 64 * GiB,
      cpuThreads: 32,
    });
    expect(
      fitsRequirements(hw, 2, {
        minVramBytes: 6 * GiB,
        minRamBytes: 0,
        minCpuThreads: 0,
      }),
    ).toBe(false);
  });

  it("zero requirements pass worker without hardware", () => {
    expect(
      fitsRequirements(null, 1, {
        minVramBytes: 0,
        minRamBytes: 0,
        minCpuThreads: 0,
      }),
    ).toBe(true);
  });

  it("worker without hardware fails non-zero requirement", () => {
    expect(
      fitsRequirements(null, 1, {
        minVramBytes: 1,
        minRamBytes: 0,
        minCpuThreads: 0,
      }),
    ).toBe(false);
  });

  it("RAM at the boundary passes (>=)", () => {
    const hw = hardware({
      vramBytes: 8 * GiB,
      ramBytes: 16 * GiB,
      cpuThreads: 8,
    });
    expect(
      fitsRequirements(hw, 1, {
        minVramBytes: 0,
        minRamBytes: 16 * GiB,
        minCpuThreads: 0,
      }),
    ).toBe(true);
  });

  it("CPU threads at the boundary passes (>=), slots < 1 treated as 1", () => {
    const hw = hardware({
      vramBytes: 8 * GiB,
      ramBytes: 16 * GiB,
      cpuThreads: 8,
    });
    expect(
      fitsRequirements(hw, 0, {
        minVramBytes: 0,
        minRamBytes: 0,
        minCpuThreads: 8,
      }),
    ).toBe(true);
  });
});

/** Заводит классы `rank 1` и `rank 2` (сидированный «Стандарт» удаляется). */
const setupClasses = (db: Database) =>
  Effect.gen(function* () {
    yield* db.delete(workerClasses);
    const [weak] = yield* db
      .insert(workerClasses)
      .values({ name: "Слабый", rank: 1 })
      .returning();
    const [strong] = yield* db
      .insert(workerClasses)
      .values({ name: "Сильный", rank: 2 })
      .returning();
    return { weak: weak!, strong: strong! };
  });

describe("eligibleWorkers", () => {
  it("worker without class is excluded", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          classId: null,
        });
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["w1"],
        });
        expect(eligible).toHaveLength(0);
      }),
    ));

  it("draining excluded", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          classId: weak.id,
          draining: true,
        });
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["w1"],
        });
        expect(eligible).toHaveLength(0);
      }),
    ));

  it("order by rank desc then id", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak, strong } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values([
          {
            id: "wb",
            publicIp: "203.0.113.1",
            versions: steamClientVersions,
            slots: 1,
            classId: weak.id,
          },
          {
            id: "wa",
            publicIp: "203.0.113.2",
            versions: steamClientVersions,
            slots: 1,
            classId: strong.id,
          },
          {
            id: "wc",
            publicIp: "203.0.113.3",
            versions: steamClientVersions,
            slots: 1,
            classId: strong.id,
          },
        ]);
        // Требования с нулями — проверка порядка через `fitsRequirements`,
        // а не через правило «только сильнейший класс» (у него своя группа тестов).
        yield* db.insert(gameRequirements).values({
          appId: 1,
          minVramBytes: 0,
          minRamBytes: 0,
          minCpuThreads: 0,
          updatedBy: null,
        });
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["wb", "wa", "wc"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["wa", "wc", "wb"]);
      }),
    ));

  it("game without requirements only on strongest class with workers", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak, strong } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values([
          {
            id: "w-weak",
            publicIp: "203.0.113.1",
            versions: steamClientVersions,
            slots: 1,
            classId: weak.id,
          },
          {
            id: "w-strong",
            publicIp: "203.0.113.2",
            versions: steamClientVersions,
            slots: 1,
            classId: strong.id,
            draining: true,
          },
        ]);
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["w-weak", "w-strong"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["w-weak"]);
      }),
    ));

  it("strongest class's only worker not in workerIds falls through to next class", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak, strong } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values([
          {
            id: "w-weak",
            publicIp: "203.0.113.1",
            versions: steamClientVersions,
            slots: 1,
            classId: weak.id,
          },
          {
            id: "w-strong",
            publicIp: "203.0.113.2",
            versions: steamClientVersions,
            slots: 1,
            classId: strong.id,
          },
        ]);
        // w-strong существует и не на обслуживании, но не передан планировщиком
        // (не подключён сейчас) — при расчёте "сильнейшего класса" не считается.
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["w-weak"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["w-weak"]);
      }),
    ));

  it("too small worker excluded by requirements", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          classId: strong.id,
          hardware: hardware({
            vramBytes: 4 * GiB,
            ramBytes: 16 * GiB,
            cpuThreads: 8,
          }),
        });
        yield* db.insert(gameRequirements).values({
          appId: 1,
          minVramBytes: 6 * GiB,
          minRamBytes: 0,
          minCpuThreads: 0,
          updatedBy: null,
        });
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["w1"],
        });
        expect(eligible).toHaveLength(0);
      }),
    ));
});

describe("allowedClasses", () => {
  it("returns all classes by rank desc", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak, strong } = yield* setupClasses(db);
        const classes = yield* allowedClasses("u1");
        expect(classes.map((c) => c.id)).toEqual([strong.id, weak.id]);
      }),
    ));
});

describe("gameAvailable", () => {
  const now = new Date("2026-10-29T12:00:00.000Z");
  const minutesAgo = (minutes: number) =>
    new Date(now.getTime() - minutes * 60 * 1000);

  it("worker seen 11 minutes ago does not make game available", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          roles: ["worker"],
          classId: weak.id,
          lastSeenAt: minutesAgo(11),
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("stats_at 1 minute ago does", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          roles: ["worker"],
          classId: weak.id,
          lastSeenAt: minutesAgo(11),
          statsAt: minutesAgo(1),
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(true);
      }),
    ));

  it("recent gamestore-only worker with a class does not make game available", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          roles: ["gamestore"],
          classId: weak.id,
          lastSeenAt: minutesAgo(1),
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("no workers at all: unavailable", () =>
    run(
      Effect.gen(function* () {
        yield* setupClasses(yield* Db);
        yield* (yield* Db).insert(games).values({ appId: 1, name: "G1" });
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("recent worker right at the WORKER_RECENT_MS boundary counts as available", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          roles: ["worker"],
          classId: weak.id,
          lastSeenAt: new Date(now.getTime() - WORKER_RECENT_MS),
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(true);
      }),
    ));
});

/** appId своей игры, вне диапазона Steam (`OWN_APP_ID_MIN` в `@cg/rpc`). */
const OWN_APP_ID = 1900000001;

describe("gameAvailable with the cloud (решение владельца 2026-12-07)", () => {
  const now = new Date("2026-12-07T06:00:00.000Z");

  /** Облако включено и настроено: класс `classId`, максимум `maxServers`. */
  const enableCloud = (classId: string, patch: Partial<CloudSettings> = {}) =>
    saveCloudSettings({
      ...defaultCloudSettings,
      enabled: true,
      maxServers: 1,
      imageId: "img",
      classId,
      regionId: "region-1",
      ...patch,
    });

  /** Нет ни одного воркера на связи, есть Steam-игра 1 и классы. */
  const noWorkers = Effect.gen(function* () {
    const db = yield* Db;
    const classes = yield* setupClasses(db);
    yield* db.insert(games).values({ appId: 1, name: "G1" });
    return classes;
  });

  it("no live worker, cloud can create a server: available", () =>
    run(
      Effect.gen(function* () {
        const { strong } = yield* noWorkers;
        yield* enableCloud(strong.id);
        expect(yield* gameAvailable("u1", 1, now)).toBe(true);
      }),
    ));

  it("cloud disabled: unavailable", () =>
    run(
      Effect.gen(function* () {
        const { strong } = yield* noWorkers;
        yield* enableCloud(strong.id, { enabled: false });
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("sticky Selectel error (auth): unavailable", () =>
    run(
      Effect.gen(function* () {
        const { strong } = yield* noWorkers;
        yield* enableCloud(strong.id);
        yield* saveCloudStatus({
          checkedAt: now.toISOString(),
          error: "401",
          pausedUntil: null,
          tokenExpiresAt: null,
          floatingIpQuota: null,
          infra: null,
          createFailures: 0,
          errorKind: "auth",
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("cloud at its maximum with a draining server: unavailable", () =>
    run(
      Effect.gen(function* () {
        const { strong } = yield* noWorkers;
        yield* enableCloud(strong.id);
        yield* (yield* Db).insert(cloudServers).values({
          name: "sel-1",
          state: "draining",
          imageId: "img",
          flavorId: "3101",
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("a cloud server is already booting: available even at the maximum", () =>
    run(
      Effect.gen(function* () {
        const { strong } = yield* noWorkers;
        yield* enableCloud(strong.id, { maxServers: 1 });
        yield* (yield* Db).insert(cloudServers).values({
          name: "sel-1",
          state: "booting",
          imageId: "img",
          flavorId: "3101",
        });
        expect(yield* gameAvailable("u1", 1, now)).toBe(true);
      }),
    ));

  it("cloud class unknown to the user: unavailable", () =>
    run(
      Effect.gen(function* () {
        yield* noWorkers;
        yield* enableCloud("00000000-0000-0000-0000-000000000000");
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("known cloud hardware too small for the game: unavailable", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* noWorkers;
        yield* enableCloud(strong.id, { maxServers: 2 });
        yield* db.insert(gameRequirements).values({
          appId: 1,
          minVramBytes: 32 * GiB,
          minRamBytes: 0,
          minCpuThreads: 0,
          updatedBy: null,
        });
        // Готовый облачный сервер давно не на связи (его нет среди живых
        // воркеров), но его железо известно: 24 ГиБ VRAM.
        yield* db.insert(workers).values({
          id: "w-cloud",
          publicIp: "203.0.113.9",
          versions: steamClientVersions,
          slots: 1,
          roles: ["worker"],
          classId: strong.id,
          hardware: hardware({
            vramBytes: 24 * GiB,
            ramBytes: 64 * GiB,
            cpuThreads: 16,
          }),
        });
        yield* db.insert(cloudServers).values({
          name: "sel-1",
          workerId: "w-cloud",
          state: "ready",
          imageId: "img",
          flavorId: "3101",
        });
        expect(yield* cloudCanServe("u1", 1, now)).toBe(false);
        expect(yield* gameAvailable("u1", 1, now)).toBe(false);
      }),
    ));

  it("своя игра без готового пакета текущей версии облако не ждёт", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* setupClasses(db);
        yield* setupOwnGame(db, "1");
        yield* enableCloud(strong.id);
        expect(yield* gameAvailable("u1", OWN_APP_ID, now)).toBe(false);
      }),
    ));

  it("своя игра с готовой текущей версией: облако годно", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* setupClasses(db);
        yield* seedOwnGame({ appId: OWN_APP_ID, slug: "soh", name: "SoH" });
        yield* enableCloud(strong.id);
        expect(yield* cloudCanServe("u1", OWN_APP_ID, now)).toBe(true);
      }),
    ));

  it("своя игра без текущей версии: облако не годно", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* setupClasses(db);
        yield* seedOwnGame({ appId: OWN_APP_ID, slug: "soh", name: "SoH" });
        yield* db
          .update(ownGames)
          .set({ version: null })
          .where(eq(ownGames.appId, OWN_APP_ID));
        yield* enableCloud(strong.id);
        expect(yield* cloudCanServe("u1", OWN_APP_ID, now)).toBe(false);
      }),
    ));

  it("удаляемая своя игра: облако не годно", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* setupClasses(db);
        yield* seedOwnGame({ appId: OWN_APP_ID, slug: "soh", name: "SoH" });
        yield* db
          .update(ownGames)
          .set({ deletingAt: now })
          .where(eq(ownGames.appId, OWN_APP_ID));
        yield* enableCloud(strong.id);
        expect(yield* cloudCanServe("u1", OWN_APP_ID, now)).toBe(false);
        expect(yield* gameAvailable("u1", OWN_APP_ID, now)).toBe(false);
      }),
    ));

  it("своя игра без живых воркеров при облаке доступна", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { strong } = yield* setupClasses(db);
        yield* seedOwnGame({ appId: OWN_APP_ID, slug: "soh", name: "SoH" });
        yield* enableCloud(strong.id);
        expect(yield* gameAvailable("u1", OWN_APP_ID, now)).toBe(true);
      }),
    ));
});

/** `WorkerStats` с заглушками нагрузки — важен только `ownGames`. */
const statsWith = (
  ownGamesList: ReadonlyArray<{ slug: string; version: string }>,
): WorkerStats => ({
  cpuPercent: 0,
  memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
  gpus: [],
  filesystems: [],
  uptimeSeconds: 0,
  ownGames: ownGamesList,
});

/** Своя игра `OWN_APP_ID` с нулевыми требованиями (не мешают проверке пакета). */
const setupOwnGame = (db: Database, version: string | null) =>
  Effect.gen(function* () {
    yield* db.insert(games).values({ appId: OWN_APP_ID, name: "SoH" });
    yield* db.insert(ownGames).values({
      appId: OWN_APP_ID,
      slug: "soh",
      version,
    });
    yield* db.insert(gameRequirements).values({
      appId: OWN_APP_ID,
      minVramBytes: 0,
      minRamBytes: 0,
      minCpuThreads: 0,
      updatedBy: null,
    });
  });

describe("eligibleWorkers for own games", () => {
  it("own game is eligible only on worker with its active package", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* setupOwnGame(db, "9.3.1-1");
        yield* db.insert(workers).values([
          {
            id: "w1",
            publicIp: "203.0.113.1",
            versions: steamClientVersions,
            slots: 1,
            classId: weak.id,
            stats: statsWith([{ slug: "soh", version: "9.3.1-1" }]),
          },
          {
            id: "w2",
            publicIp: "203.0.113.2",
            versions: steamClientVersions,
            slots: 1,
            classId: weak.id,
            stats: statsWith([]),
          },
        ]);
        const eligible = yield* eligibleWorkers("u1", OWN_APP_ID, {
          workerIds: ["w1", "w2"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["w1"]);
      }),
    ));

  it("stale package version is not eligible", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* setupOwnGame(db, "9.3.1-1");
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          classId: weak.id,
          stats: statsWith([{ slug: "soh", version: "9.3.1-0" }]),
        });
        const eligible = yield* eligibleWorkers("u1", OWN_APP_ID, {
          workerIds: ["w1"],
        });
        expect(eligible).toHaveLength(0);
      }),
    ));

  it("own game without a current version is eligible nowhere", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* setupOwnGame(db, null);
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          classId: weak.id,
          stats: statsWith([{ slug: "soh", version: "1" }]),
        });
        const eligible = yield* eligibleWorkers("u1", OWN_APP_ID, {
          workerIds: ["w1"],
        });
        expect(eligible).toHaveLength(0);
      }),
    ));

  it("steam game ignores ownGames in stats", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 570, name: "Dota 2" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          versions: steamClientVersions,
          slots: 1,
          classId: weak.id,
          stats: statsWith([]),
        });
        const eligible = yield* eligibleWorkers("u1", 570, {
          workerIds: ["w1"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["w1"]);
      }),
    ));
});

describe("eligibleWorkers and the EGS capability of the agent (план «Epic Games Store»)", () => {
  /** appId каталога EGS (диапазон `isEgsAppId`). */
  const EGS_APP = 1_800_000_321;

  it("egs game is eligible only on workers whose agent reports egs: true; a Steam game still goes to the old agent", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values([
          // Агент старше EGS: поля `egs` в `versions` нет вовсе.
          {
            id: "w-old",
            publicIp: "203.0.113.1",
            slots: 1,
            classId: weak.id,
            versions: steamClientVersions,
          },
          {
            id: "w-false",
            publicIp: "203.0.113.2",
            slots: 1,
            classId: weak.id,
            versions: { ...steamClientVersions, egs: false },
          },
          {
            id: "w-egs",
            publicIp: "203.0.113.3",
            slots: 1,
            classId: weak.id,
            versions: { ...steamClientVersions, egs: true },
          },
          // Агента ещё не было на связи — версий нет.
          { id: "w-none", publicIp: "203.0.113.4", slots: 1, classId: weak.id },
        ]);
        const workerIds = ["w-old", "w-false", "w-egs", "w-none"];
        const egs = yield* eligibleWorkers("u1", EGS_APP, { workerIds });
        expect(egs.map((w) => w.id)).toEqual(["w-egs"]);
        const steam = yield* eligibleWorkers("u1", 1, { workerIds });
        expect(steam.map((w) => w.id)).toEqual(["w-egs", "w-false", "w-old"]);
      }),
    ));
});

describe("eligibleWorkers and the Steam client template (спека 2026-11-09 §5)", () => {
  it("steam game skips workers without a built Steam client", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values([
          {
            id: "w-null",
            publicIp: "203.0.113.1",
            slots: 1,
            classId: weak.id,
            versions: { ...steamClientVersions, steamClientBuiltAt: null },
          },
          // Агент ещё не подключался — версий нет вовсе.
          { id: "w-none", publicIp: "203.0.113.2", slots: 1, classId: weak.id },
          {
            id: "w-ready",
            publicIp: "203.0.113.3",
            slots: 1,
            classId: weak.id,
            versions: steamClientVersions,
          },
        ]);
        const eligible = yield* eligibleWorkers("u1", 1, {
          workerIds: ["w-null", "w-none", "w-ready"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["w-ready"]);
      }),
    ));

  it("own game does not need the Steam client", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* setupOwnGame(db, "9.3.1-1");
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          slots: 1,
          classId: weak.id,
          versions: { ...steamClientVersions, steamClientBuiltAt: null },
          stats: statsWith([{ slug: "soh", version: "9.3.1-1" }]),
        });
        const eligible = yield* eligibleWorkers("u1", OWN_APP_ID, {
          workerIds: ["w1"],
        });
        expect(eligible.map((w) => w.id)).toEqual(["w1"]);
      }),
    ));

  it("gameAvailable: a recent worker without the Steam client does not make a Steam game available", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { weak } = yield* setupClasses(db);
        yield* db.insert(games).values({ appId: 1, name: "G1" });
        yield* db.insert(workers).values({
          id: "w1",
          publicIp: "203.0.113.1",
          slots: 1,
          roles: ["worker"],
          classId: weak.id,
          lastSeenAt: new Date(),
          versions: { ...steamClientVersions, steamClientBuiltAt: null },
        });
        expect(yield* gameAvailable("u1", 1, new Date())).toBe(false);
      }),
    ));
});
