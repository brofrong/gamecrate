// Общая библиотека игр облачных серверов: занятость и порядок вытеснения версий,
// индекс задач общего хранилища, серверы общего режима и место в хранилище.
import { defaultCloudSettings, type WorkerStats } from "@cg/rpc";
import { describe, expect, it } from "bun:test";
import { Effect, Exit } from "effect";
import {
  cloudServers,
  Db,
  evictionCandidates,
  games,
  installJobs,
  librarySpace,
  currentOwnPackages,
  ownGameCopies,
  SHARED_PLACE,
  saveCloudSettings,
  sessions,
  sharedCloudWorkerIds,
  sharedRuntimes,
  sharedVersionBusy,
  sharedVersions,
  user,
  workers,
} from "../src/index";
import { DbTest, seedOwnGame } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-11T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

const insertUser = (db: Db["Service"], id: string) =>
  db.insert(user).values({
    id,
    name: "n",
    email: `${id}@steam.invalid`,
    emailVerified: false,
  });

const insertGames = (db: Db["Service"], appIds: ReadonlyArray<number>) =>
  db
    .insert(games)
    .values(appIds.map((appId) => ({ appId, name: `Game ${appId}` })));

const insertVersion = (
  db: Db["Service"],
  v: {
    readonly id: string;
    readonly appId: number;
    readonly publishedAt: Date;
    readonly sizeBytes?: number;
    readonly deletingAt?: Date;
  },
) =>
  db.insert(sharedVersions).values({
    id: v.id,
    appId: v.appId,
    buildId: `build-${v.id}`,
    path: `games/${v.appId}/build-${v.id}`,
    sizeBytes: v.sizeBytes ?? 1000,
    publishedAt: v.publishedAt,
    deletingAt: v.deletingAt ?? null,
  });

const insertSession = (
  db: Db["Service"],
  s: {
    readonly id: string;
    readonly userId: string;
    readonly appId: number;
    readonly state: (typeof sessions.$inferInsert)["state"];
    readonly sharedVersionId?: string;
    readonly createdAt?: Date;
  },
) =>
  db.insert(sessions).values({
    id: s.id,
    userId: s.userId,
    appId: s.appId,
    state: s.state,
    sharedVersionId: s.sharedVersionId ?? null,
    createdAt: s.createdAt ?? now,
  });

const busyIds = (db: Db["Service"]) =>
  db
    .select({ id: sharedVersions.id })
    .from(sharedVersions)
    .where(sharedVersionBusy)
    .pipe(Effect.map((rows) => rows.map((row) => row.id).sort()));

const insertWorker = (
  db: Db["Service"],
  id: string,
  stats: WorkerStats | null = null,
  statsAt: Date | null = null,
) => db.insert(workers).values({ id, publicIp: "", slots: 1, stats, statsAt });

const insertCloudServer = (
  db: Db["Service"],
  row: {
    readonly name: string;
    readonly workerId: string | null;
    readonly state: (typeof cloudServers.$inferInsert)["state"];
    readonly sharedLibrary: boolean;
  },
) =>
  db.insert(cloudServers).values({
    ...row,
    imageId: "img",
    flavorId: "flavor",
  });

const statsWithShared = (
  fs: { totalBytes: number; usedBytes: number; freeBytes: number } | null,
): WorkerStats => ({
  cpuPercent: 1,
  memory: { totalBytes: 1, usedBytes: 1, cacheBytes: 0 },
  gpus: [],
  filesystems: [
    {
      purposes: ["scratch", "library"],
      totalBytes: 5,
      usedBytes: 1,
      freeBytes: 4,
    },
    ...(fs === null ? [] : [{ purposes: ["sharedLibrary" as const], ...fs }]),
  ],
  uptimeSeconds: 1,
});

describe("sharedVersionBusy", () => {
  it("busy covers starting and queued sessions", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGames(db, [570, 730]);
        yield* insertUser(db, "u1");
        yield* insertUser(db, "u2");
        yield* insertVersion(db, {
          id: "cs",
          appId: 730,
          publishedAt: ago(3 * DAY),
        });
        yield* insertVersion(db, {
          id: "dota-old",
          appId: 570,
          publishedAt: ago(5 * DAY),
        });
        yield* insertVersion(db, {
          id: "dota-new",
          appId: 570,
          publishedAt: ago(1 * DAY),
        });
        expect(yield* busyIds(db)).toEqual([]);

        yield* insertSession(db, {
          id: "s1",
          userId: "u1",
          appId: 730,
          state: "starting",
          sharedVersionId: "cs",
        });
        expect(yield* busyIds(db)).toEqual(["cs"]);

        yield* insertSession(db, {
          id: "s2",
          userId: "u2",
          appId: 570,
          state: "queued",
        });
        expect(yield* busyIds(db)).toEqual(["cs", "dota-new"]);
      }),
    ));

  it("ended session that still holds a slot keeps the version busy", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGames(db, [570]);
        yield* insertUser(db, "u1");
        yield* insertWorker(db, "w1");
        yield* insertVersion(db, {
          id: "v1",
          appId: 570,
          publishedAt: ago(DAY),
        });
        yield* db.insert(sessions).values({
          id: "s1",
          userId: "u1",
          appId: 570,
          state: "ended",
          workerId: "w1",
          slot: 0,
          sharedVersionId: "v1",
        });
        expect(yield* busyIds(db)).toEqual(["v1"]);
      }),
    ));
});

describe("evictionCandidates", () => {
  it("eviction order: stale first, then oldest launch, never launched by publish time", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGames(db, [10, 20, 30]);
        yield* insertUser(db, "u1");
        yield* insertVersion(db, {
          id: "a-old",
          appId: 10,
          publishedAt: ago(40 * DAY),
        });
        yield* insertVersion(db, {
          id: "a-new",
          appId: 10,
          publishedAt: ago(20 * DAY),
        });
        yield* insertVersion(db, {
          id: "b",
          appId: 20,
          publishedAt: ago(5 * DAY),
        });
        yield* insertVersion(db, {
          id: "c",
          appId: 30,
          publishedAt: ago(30 * DAY),
        });
        yield* insertSession(db, {
          id: "s-a1",
          userId: "u1",
          appId: 10,
          state: "ended",
          sharedVersionId: "a-new",
          createdAt: ago(15 * DAY),
        });
        yield* insertSession(db, {
          id: "s-a2",
          userId: "u1",
          appId: 10,
          state: "ended",
          sharedVersionId: "a-new",
          createdAt: ago(10 * DAY),
        });
        yield* insertSession(db, {
          id: "s-c",
          userId: "u1",
          appId: 30,
          state: "ended",
          sharedVersionId: "c",
          createdAt: ago(DAY),
        });

        const candidates = yield* evictionCandidates();

        expect(candidates.map((c) => c.id)).toEqual([
          "a-old",
          "a-new",
          "b",
          "c",
        ]);
        expect(candidates.map((c) => c.stale)).toEqual([
          true,
          false,
          false,
          false,
        ]);
        const [aOld, aNew, b] = candidates;
        expect(aOld?.lastLaunchAt).toBeNull();
        expect(aNew?.lastLaunchAt).toEqual(ago(10 * DAY));
        expect(b).toEqual({
          id: "b",
          appId: 20,
          buildId: "build-b",
          path: "games/20/build-b",
          sizeBytes: 1000,
          lastLaunchAt: null,
          publishedAt: ago(5 * DAY),
          stale: false,
        });
      }),
    ));

  it("excludes deleting versions", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGames(db, [10, 20]);
        yield* insertUser(db, "u1");
        yield* insertVersion(db, {
          id: "gone",
          appId: 10,
          publishedAt: ago(5 * DAY),
          deletingAt: ago(1000),
        });
        yield* insertVersion(db, {
          id: "busy",
          appId: 20,
          publishedAt: ago(5 * DAY),
        });
        yield* insertVersion(db, {
          id: "free",
          appId: 10,
          publishedAt: ago(DAY),
        });
        yield* insertSession(db, {
          id: "s1",
          userId: "u1",
          appId: 20,
          state: "playing",
          sharedVersionId: "busy",
        });

        const candidates = yield* evictionCandidates();

        expect(candidates.map((c) => c.id)).toEqual(["free"]);
      }),
    ));
});

describe("install_jobs shared library", () => {
  it("shared job index allows one active job per app", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertGames(db, [570]);
        yield* insertUser(db, "u1");
        yield* insertWorker(db, "w1");
        yield* insertWorker(db, "w2");
        yield* insertWorker(db, "w3");
        yield* db.insert(installJobs).values({
          id: "done",
          appId: 570,
          userId: "u1",
          workerId: "w3",
          state: "done",
          library: "shared",
        });
        yield* db.insert(installJobs).values({
          id: "j1",
          appId: 570,
          userId: "u1",
          workerId: "w1",
          library: "shared",
        });

        const second = yield* db
          .insert(installJobs)
          .values({
            id: "j2",
            appId: 570,
            userId: "u1",
            workerId: "w2",
            library: "shared",
          })
          .pipe(Effect.exit);

        expect(Exit.isFailure(second)).toBe(true);
        expect(String(Exit.isFailure(second) ? second.cause : "")).toContain(
          "install_jobs_active_shared_app_idx",
        );

        yield* db.insert(installJobs).values({
          id: "local",
          appId: 570,
          userId: "u1",
          workerId: "w2",
        });
      }),
    ));
});

describe("sharedCloudWorkerIds", () => {
  it("sharedCloudWorkerIds returns only live shared rows", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        for (const id of ["w-shared", "w-local", "w-deleted"]) {
          yield* insertWorker(db, id);
        }
        yield* insertCloudServer(db, {
          name: "shared",
          workerId: "w-shared",
          state: "ready",
          sharedLibrary: true,
        });
        yield* insertCloudServer(db, {
          name: "local",
          workerId: "w-local",
          state: "ready",
          sharedLibrary: false,
        });
        yield* insertCloudServer(db, {
          name: "deleted",
          workerId: "w-deleted",
          state: "deleted",
          sharedLibrary: true,
        });
        yield* insertCloudServer(db, {
          name: "requested",
          workerId: null,
          state: "requested",
          sharedLibrary: true,
        });

        const ids = yield* sharedCloudWorkerIds();

        expect([...ids]).toEqual(["w-shared"]);
      }),
    ));
});

describe("librarySpace", () => {
  it("librarySpace uses fresh shared stats", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertWorker(
          db,
          "w-old",
          statsWithShared({ totalBytes: 9000, usedBytes: 1, freeBytes: 8999 }),
          ago(90_000),
        );
        yield* insertWorker(
          db,
          "w-fresh",
          statsWithShared({ totalBytes: 1000, usedBytes: 250, freeBytes: 700 }),
          ago(10_000),
        );
        yield* insertWorker(db, "w-no-fs", statsWithShared(null), ago(1_000));
        yield* insertWorker(
          db,
          "w-local",
          statsWithShared({ totalBytes: 5, usedBytes: 1, freeBytes: 4 }),
          ago(500),
        );
        yield* insertCloudServer(db, {
          name: "old",
          workerId: "w-old",
          state: "ready",
          sharedLibrary: true,
        });
        yield* insertCloudServer(db, {
          name: "fresh",
          workerId: "w-fresh",
          state: "ready",
          sharedLibrary: true,
        });
        yield* insertCloudServer(db, {
          name: "no-fs",
          workerId: "w-no-fs",
          state: "booting",
          sharedLibrary: true,
        });
        yield* insertCloudServer(db, {
          name: "local",
          workerId: "w-local",
          state: "ready",
          sharedLibrary: false,
        });

        const space = yield* librarySpace(now);

        expect(space).toEqual({
          totalBytes: 1000,
          freeBytes: 700,
          usedBytes: 300,
          measured: true,
        });
      }),
    ));

  it("librarySpace falls back to sizeGb minus versions without fresh stats", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 100 },
        });
        yield* insertGames(db, [10, 20]);
        yield* insertVersion(db, {
          id: "a",
          appId: 10,
          publishedAt: ago(DAY),
          sizeBytes: 3 * 1024 ** 3,
        });
        yield* insertVersion(db, {
          id: "b",
          appId: 20,
          publishedAt: ago(DAY),
          sizeBytes: 1024 ** 3,
          deletingAt: ago(1000),
        });
        yield* db.insert(sharedRuntimes).values({
          appId: 1628350,
          buildId: "r1",
          path: "runtimes/1628350/r1",
          sizeBytes: 512 * 1024 ** 2,
          publishedAt: ago(DAY),
        });
        yield* insertWorker(
          db,
          "w-stale",
          statsWithShared({ totalBytes: 1000, usedBytes: 1, freeBytes: 999 }),
          ago(121_000),
        );
        yield* insertCloudServer(db, {
          name: "stale",
          workerId: "w-stale",
          state: "ready",
          sharedLibrary: true,
        });

        const space = yield* librarySpace(now);

        const total = 100 * 1024 ** 3;
        const used = 4.5 * 1024 ** 3;
        expect(space).toEqual({
          totalBytes: total,
          usedBytes: used,
          freeBytes: total - used,
          measured: false,
        });
      }),
    ));

  it("оценка без замера вычитает готовые и удаляемые копии пакетов общей библиотеки", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const GiB = 1024 ** 3;
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 100 },
        });
        const copy = (
          slug: string,
          place: string,
          state: (typeof ownGameCopies.$inferInsert)["state"],
          spaceBytes: number,
        ) =>
          Effect.gen(function* () {
            const appId = yield* seedOwnGame({ slug, name: slug });
            const pkg = (yield* currentOwnPackages()).find(
              (p) => p.appId === appId,
            );
            if (pkg === undefined) return yield* Effect.die("нет версии");
            yield* db.insert(ownGameCopies).values({
              versionId: pkg.versionId,
              place,
              state,
              spaceBytes,
              spaceGrantedAt: now,
            });
          });
        yield* copy("ready", SHARED_PLACE, "ready", 2 * GiB);
        yield* copy("removing", SHARED_PLACE, "removing", GiB);
        // Своё место сервера — не общая библиотека.
        yield* copy("local", "w1", "ready", 7 * GiB);
        // Копия в раскладке — место в полёте, его считает оркестратор отдельно.
        yield* copy("placing", SHARED_PLACE, "placing", 4 * GiB);

        expect(yield* librarySpace(now)).toEqual({
          totalBytes: 100 * GiB,
          usedBytes: 3 * GiB,
          freeBytes: 97 * GiB,
          measured: false,
        });
      }),
    ));
});
