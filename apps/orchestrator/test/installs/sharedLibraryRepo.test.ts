// Общая библиотека игр в базе: выбор версии, задачи установки в хранилище, их итог,
// учёт места и строки для удаления и сверки.
import { describe, expect, it } from "bun:test";
import {
  Db,
  gamestoreApps,
  games,
  installJobs,
  sharedRuntimes,
  sharedVersions,
  user,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import { asc, eq } from "drizzle-orm";
import { Effect, Layer, References } from "effect";
import { installErrors } from "../../src/installs/InstallDispatcher";
import * as InstallRepo from "../../src/installs/InstallRepo";
import * as SharedLibraryRepo from "../../src/installs/SharedLibraryRepo";
import { at, like } from "../support";

const run = <A, E>(body: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(
    body.pipe(
      Effect.provideService(References.MinimumLogLevel, "Error"),
      Effect.provide(
        DbTest.pipe(
          Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
        ),
      ),
    ),
  );

const GAME = 570;
const OTHER = 400;
const t0 = new Date("2026-12-11T12:00:00Z");

/** Игры, пользователи и серверы установки (не в обслуживании). */
const seed = (opts: {
  readonly users?: ReadonlyArray<string>;
  readonly workers?: ReadonlyArray<string>;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(games).values([
      { appId: GAME, name: "Dota 2" },
      { appId: OTHER, name: "Portal" },
    ]);
    for (const id of opts.users ?? [])
      yield* db.insert(user).values({
        id,
        name: id,
        email: `${id}@steam.invalid`,
        emailVerified: false,
      });
    for (const id of opts.workers ?? [])
      yield* db.insert(workers).values({
        id,
        publicIp: "203.0.113.7",
        slots: 0,
        roles: ["worker", "gamestore"],
      });
  });

const insertVersion = (v: {
  readonly id: string;
  readonly appId?: number;
  readonly buildId?: string;
  readonly publishedAt: Date;
  readonly sizeBytes?: number;
  readonly deletingAt?: Date;
  readonly egsCatalogBuild?: string;
  readonly prefixProton?: string;
  readonly runtimes?: Array<string>;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const appId = v.appId ?? GAME;
    const buildId = v.buildId ?? `b-${v.id}`;
    yield* db.insert(sharedVersions).values({
      id: v.id,
      appId,
      buildId,
      path: `games/${appId}/${buildId}`,
      sizeBytes: v.sizeBytes ?? 1000,
      publishedAt: v.publishedAt,
      deletingAt: v.deletingAt ?? null,
      egsCatalogBuild: v.egsCatalogBuild ?? null,
      prefixProton: v.prefixProton ?? null,
      runtimes: v.runtimes ?? [],
    });
  });

const insertRuntime = (appId: number, buildId: string, publishedAt: Date) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sharedRuntimes).values({
      appId,
      buildId,
      path: `runtimes/${appId}/${buildId}`,
      sizeBytes: 10,
      publishedAt,
    });
  });

const versionRows = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(sharedVersions)
      .orderBy(asc(sharedVersions.publishedAt));
  });

const jobRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(installJobs)
      .where(eq(installJobs.id, id));
    if (row === undefined) return yield* Effect.die(`no job ${id}`);
    return row;
  });

/** Задача общего хранилища на `workerId`, уже выданная агенту (`running`). */
const runningSharedJob = (
  workerId: string,
  appId: number,
  userId: string,
  now: Date,
  egsCatalogBuild: string | null = null,
) =>
  Effect.gen(function* () {
    const jobId = yield* InstallRepo.createJob(
      workerId,
      appId,
      userId,
      egsCatalogBuild,
      "shared",
    );
    const claim = yield* InstallRepo.claimNext([workerId], now);
    expect(claim?.job).toEqual({ id: jobId, appId, userId, library: "shared" });
    return jobId;
  });

describe("shared versions", () => {
  it("freshVersion ignores deleting and stale egs builds", () =>
    run(
      Effect.gen(function* () {
        yield* seed({});
        yield* insertVersion({
          id: "old",
          publishedAt: at(t0, -200),
          egsCatalogBuild: "cat-1",
          prefixProton: "proton-9",
          runtimes: ["runtimes/1628350/20"],
        });
        // Новее, но удаляется — не годится.
        yield* insertVersion({
          id: "gone",
          publishedAt: at(t0, -100),
          egsCatalogBuild: "cat-2",
          deletingAt: at(t0, -50),
        });

        expect(yield* SharedLibraryRepo.freshVersion(GAME)).toEqual({
          id: "old",
          appId: GAME,
          buildId: "b-old",
          path: `games/${GAME}/b-old`,
          prefixProton: "proton-9",
          runtimes: ["runtimes/1628350/20"],
        });
        expect((yield* SharedLibraryRepo.freshVersion(GAME, null))?.id).toBe(
          "old",
        );
        // Сборка каталога EGS: годится совпадение и по `egsCatalogBuild`, и по `buildId`.
        expect((yield* SharedLibraryRepo.freshVersion(GAME, "cat-1"))?.id).toBe(
          "old",
        );
        expect((yield* SharedLibraryRepo.freshVersion(GAME, "b-old"))?.id).toBe(
          "old",
        );
        expect(
          yield* SharedLibraryRepo.freshVersion(GAME, "cat-2"),
        ).toBeUndefined();
        expect(yield* SharedLibraryRepo.freshVersion(OTHER)).toBeUndefined();

        expect(yield* SharedLibraryRepo.hasDeletingVersion(GAME)).toBe(true);
        expect(yield* SharedLibraryRepo.hasDeletingVersion(OTHER)).toBe(false);
      }),
    ));

  it("mountOf points at the version's steamapps, prefix and runtimes", () => {
    const version = {
      id: "v",
      appId: GAME,
      buildId: "7",
      path: `games/${GAME}/7`,
      runtimes: ["runtimes/1628350/20"],
    };
    expect(
      SharedLibraryRepo.mountOf({ ...version, prefixProton: "proton-9" }),
    ).toEqual({
      version: `games/${GAME}/7/steamapps`,
      prefix: { path: `games/${GAME}/7/prefix`, protonBuild: "proton-9" },
      runtimes: ["runtimes/1628350/20/steamapps"],
    });
    expect(
      SharedLibraryRepo.mountOf({ ...version, prefixProton: null }),
    ).not.toHaveProperty("prefix");
  });

  it("latestRuntimes gives the newest build of each runtime", () =>
    run(
      Effect.gen(function* () {
        yield* insertRuntime(1628350, "19", at(t0, -200));
        yield* insertRuntime(1628350, "20", at(t0, -100));
        yield* insertRuntime(1070560, "5", at(t0, -300));
        expect([...(yield* SharedLibraryRepo.latestRuntimes())].sort()).toEqual(
          ["runtimes/1070560/5", "runtimes/1628350/20"],
        );
      }),
    ));
});

describe("shared install jobs", () => {
  it("createJob shared joins existing active shared job", () =>
    run(
      Effect.gen(function* () {
        yield* seed({ users: ["u1", "u2"], workers: ["sh-a", "sh-b"] });
        const first = yield* InstallRepo.createJob(
          "sh-a",
          GAME,
          "u1",
          null,
          "shared",
        );
        // Другой сервер, та же игра: задача в хранилище одна на игру.
        expect(
          yield* InstallRepo.createJob("sh-b", GAME, "u2", null, "shared"),
        ).toBe(first);
        like(yield* jobRow(first), {
          workerId: "sh-a",
          library: "shared",
          state: "queued",
        });
        like(yield* SharedLibraryRepo.lockActiveSharedJob(GAME), {
          id: first,
          workerId: "sh-a",
          cancelRequestedAt: null,
        });
        expect(
          yield* SharedLibraryRepo.lockActiveSharedJob(OTHER),
        ).toBeUndefined();
        // Локальная установка той же игры на другом сервере — своя задача.
        const local = yield* InstallRepo.createJob("sh-b", GAME, "u2");
        expect(local).not.toBe(first);
        like(yield* jobRow(local), { library: null });
      }),
    ));

  it("finish writes shared version and runtimes, not gamestore_apps", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed({ users: ["u1"], workers: ["sh-a"] });
        // Рантайм, который уже лежал в хранилище и был нижним слоем установки.
        yield* insertRuntime(1070560, "5", at(t0, -300));
        const jobId = yield* runningSharedJob("sh-a", GAME, "u1", t0, "cat-3");

        expect(
          yield* InstallRepo.finish(
            "sh-a",
            jobId,
            {
              sizeBytes: 5000,
              buildId: "77",
              shared: {
                path: `games/${GAME}/77`,
                prefix: { path: `games/${GAME}/77/prefix`, protonBuild: "p9" },
                runtimes: [
                  {
                    appId: 1628350,
                    buildId: "20",
                    path: "runtimes/1628350/20",
                    sizeBytes: 300,
                  },
                ],
              },
            },
            at(t0, 10),
          ),
        ).toEqual([]);

        const [version, ...rest] = yield* versionRows();
        expect(rest).toEqual([]);
        like(version, {
          appId: GAME,
          buildId: "77",
          path: `games/${GAME}/77`,
          sizeBytes: 5000,
          egsCatalogBuild: "cat-3",
          prefixProton: "p9",
          publishedAt: at(t0, 10),
          deletingAt: null,
        });
        expect([...(version?.runtimes ?? [])].sort()).toEqual([
          "runtimes/1070560/5",
          "runtimes/1628350/20",
        ]);
        like(
          yield* db
            .select()
            .from(sharedRuntimes)
            .where(eq(sharedRuntimes.appId, 1628350)),
          [
            {
              buildId: "20",
              path: "runtimes/1628350/20",
              sizeBytes: 300,
              publishedAt: at(t0, 10),
            },
          ],
        );
        expect(yield* db.select().from(gamestoreApps)).toEqual([]);
        like(yield* jobRow(jobId), { state: "done" });
      }),
    ));

  it("finish keeps existing version on duplicate build", () =>
    run(
      Effect.gen(function* () {
        yield* seed({ users: ["u1"], workers: ["sh-a"] });
        yield* insertVersion({
          id: "existing",
          buildId: "77",
          publishedAt: at(t0, -100),
          sizeBytes: 1,
        });
        yield* insertRuntime(1628350, "20", at(t0, -100));
        const jobId = yield* runningSharedJob("sh-a", GAME, "u1", t0);

        yield* InstallRepo.finish(
          "sh-a",
          jobId,
          {
            sizeBytes: 5000,
            buildId: "77",
            shared: {
              path: `games/${GAME}/77`,
              prefix: null,
              runtimes: [
                {
                  appId: 1628350,
                  buildId: "20",
                  path: "runtimes/1628350/20",
                  sizeBytes: 999,
                },
              ],
            },
          },
          at(t0, 10),
        );

        like(yield* versionRows(), [
          { id: "existing", sizeBytes: 1, publishedAt: at(t0, -100) },
        ]);
        const db = yield* Db;
        like(yield* db.select().from(sharedRuntimes), [
          { buildId: "20", sizeBytes: 10 },
        ]);
        like(yield* jobRow(jobId), { state: "done" });
      }),
    ));

  it("finish of the same egs build under a new catalog build moves the version to it", () =>
    run(
      Effect.gen(function* () {
        yield* seed({ users: ["u1"], workers: ["sh-a"] });
        const publish = (egsCatalogBuild: string, now: Date) =>
          Effect.gen(function* () {
            const jobId = yield* runningSharedJob(
              "sh-a",
              GAME,
              "u1",
              now,
              egsCatalogBuild,
            );
            yield* InstallRepo.finish(
              "sh-a",
              jobId,
              {
                sizeBytes: 5000,
                buildId: "B",
                shared: { path: `games/${GAME}/B`, prefix: null, runtimes: [] },
              },
              at(now, 10),
            );
          });
        yield* publish("cat-X", t0);
        yield* publish("cat-Y", at(t0, 100));

        like(yield* versionRows(), [
          { buildId: "B", egsCatalogBuild: "cat-Y" },
        ]);
        expect(
          (yield* SharedLibraryRepo.freshVersion(GAME, "cat-Y"))?.buildId,
        ).toBe("B");
      }),
    ));

  it("finish fails a shared job from an agent that did not publish it", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed({ users: ["u1"], workers: ["sh-a"] });
        const jobId = yield* runningSharedJob("sh-a", GAME, "u1", t0);

        yield* InstallRepo.finish(
          "sh-a",
          jobId,
          { sizeBytes: 5000, buildId: "77" },
          at(t0, 10),
        );

        like(yield* jobRow(jobId), {
          state: "failed",
          error: installErrors.interrupted,
        });
        expect(yield* versionRows()).toEqual([]);
        expect(yield* db.select().from(gamestoreApps)).toEqual([]);
      }),
    ));
});

describe("shared library space", () => {
  it("space requests wait oldest first, granted copies count in flight", () =>
    run(
      Effect.gen(function* () {
        yield* seed({ users: ["u1"], workers: ["sh-a", "sh-b", "local"] });
        const first = yield* runningSharedJob("sh-a", GAME, "u1", t0);
        const second = yield* runningSharedJob("sh-b", OTHER, "u1", at(t0, 1));
        // Локальная задача в счёт общей библиотеки не идёт.
        yield* InstallRepo.createJob("local", GAME, "u1");
        yield* InstallRepo.claimNext(["local"], at(t0, 2));
        expect(yield* SharedLibraryRepo.runningSharedJobs()).toBe(2);

        // Чужой агент место для задачи не просит.
        expect(yield* SharedLibraryRepo.requestSpace("sh-b", first, 100)).toBe(
          false,
        );
        expect(yield* SharedLibraryRepo.pendingSpace()).toEqual([]);

        expect(yield* SharedLibraryRepo.requestSpace("sh-b", second, 200)).toBe(
          true,
        );
        expect(yield* SharedLibraryRepo.requestSpace("sh-a", first, 100)).toBe(
          true,
        );
        expect(yield* SharedLibraryRepo.pendingSpace()).toEqual([
          { jobId: first, workerId: "sh-a", sizeBytes: 100 },
          { jobId: second, workerId: "sh-b", sizeBytes: 200 },
        ]);
        expect(yield* SharedLibraryRepo.inFlightBytes()).toBe(0);

        expect(yield* SharedLibraryRepo.grant(first, at(t0, 5))).toBe(true);
        expect(yield* SharedLibraryRepo.grant(first, at(t0, 6))).toBe(false);
        like(yield* jobRow(first), { sharedGrantedAt: at(t0, 5) });
        // Повторный запрос после разрешения размер не меняет.
        expect(yield* SharedLibraryRepo.requestSpace("sh-a", first, 999)).toBe(
          false,
        );
        expect(yield* SharedLibraryRepo.pendingSpace()).toEqual([
          { jobId: second, workerId: "sh-b", sizeBytes: 200 },
        ]);
        expect(yield* SharedLibraryRepo.inFlightBytes()).toBe(100);
        expect(yield* SharedLibraryRepo.grantedRunning()).toEqual([
          { jobId: first, workerId: "sh-a" },
        ]);
        expect(yield* SharedLibraryRepo.grantedRunning("sh-b")).toEqual([]);
      }),
    ));
});

describe("shared library deletion and sweep", () => {
  it("marks, removes and restores versions; sweep drops missing rows", () =>
    run(
      Effect.gen(function* () {
        yield* seed({ users: ["u1"], workers: ["sh-a"] });
        yield* insertVersion({ id: "a", publishedAt: at(t0, -300) });
        yield* insertVersion({ id: "b", publishedAt: at(t0, -200) });
        yield* insertVersion({
          id: "c",
          appId: OTHER,
          publishedAt: at(t0, -100),
        });
        yield* insertRuntime(1628350, "20", at(t0, -100));
        const jobId = yield* runningSharedJob("sh-a", OTHER, "u1", t0);

        expect(yield* SharedLibraryRepo.markDeleting(["a", "b"], t0)).toEqual([
          "a",
          "b",
        ]);
        // Уже удаляемую не помечаем второй раз.
        expect(yield* SharedLibraryRepo.markDeleting(["a"], at(t0, 1))).toEqual(
          [],
        );
        like(yield* SharedLibraryRepo.deletingVersions(), [
          { id: "a", path: `games/${GAME}/b-a` },
          { id: "b", path: `games/${GAME}/b-b` },
        ]);

        expect(yield* SharedLibraryRepo.removeVersion("a")).toBe(true);
        yield* SharedLibraryRepo.clearDeleting("b", "rm failed");
        // Не помеченную строку итог удаления не трогает.
        expect(yield* SharedLibraryRepo.removeVersion("b")).toBe(false);
        // Поздний отказ по версии, которую уже не удаляют, ошибку ей не пишет.
        yield* SharedLibraryRepo.clearDeleting("c", "late");
        like(yield* versionRows(), [
          { id: "b", deletingAt: null, deleteError: "rm failed" },
          { id: "c", deleteError: null },
        ]);
        expect(yield* SharedLibraryRepo.deletingVersions()).toEqual([]);

        const known = yield* SharedLibraryRepo.knownPaths();
        expect([...known.versions].sort()).toEqual([
          `games/${OTHER}/b-c`,
          `games/${GAME}/b-b`,
        ]);
        expect(known.runtimes).toEqual(["runtimes/1628350/20"]);
        expect(known.staging).toEqual([jobId]);

        expect(
          yield* SharedLibraryRepo.dropMissing([
            `games/${GAME}/b-b`,
            "runtimes/1628350/20",
            "games/1/unknown",
          ]),
        ).toBe(2);
        like(yield* versionRows(), [{ id: "c" }]);
        expect((yield* SharedLibraryRepo.knownPaths()).runtimes).toEqual([]);
      }),
    ));
});
