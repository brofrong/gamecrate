// Место в общей библиотеке: разрешение копий, вытеснение версий, доставка удаления
// агенту хранилища и сверка хранилища с базой.
import { describe, expect, it } from "bun:test";
import {
  cloudServers,
  currentOwnPackages,
  Db,
  games,
  installJobs,
  ownGameCopies,
  requestCopySpace,
  SHARED_PLACE,
  saveCloudSettings,
  setCopyState,
  setCopyWriter,
  sharedVersions,
  upsertCopy,
  user,
  workers,
} from "@cg/db";
import { DbTest, seedOwnGame } from "@cg/db/test";
import {
  type AgentCommand,
  type AgentReport,
  defaultCloudSettings,
} from "@cg/rpc";
import { asc, eq } from "drizzle-orm";
import { Effect, Layer, Logger, References, type Scope } from "effect";
import { AgentHub, type AgentHubEvent } from "../../src/agents/AgentHub";
import * as InstallRepo from "../../src/installs/InstallRepo";
import { SharedLibrary } from "../../src/installs/SharedLibrary";
import * as SharedLibraryRepo from "../../src/installs/SharedLibraryRepo";
import { at, connectWorker, type FakeHub, makeFakeHub } from "../support";

type Env = Db | AgentHub | SharedLibrary | Scope.Scope;

const run = <A, E>(body: (fake: FakeHub) => Effect.Effect<A, E, Env>) => {
  const fake = makeFakeHub();
  return Effect.runPromise(
    Effect.scoped(body(fake)).pipe(
      Effect.provideService(References.MinimumLogLevel, "Error"),
      Effect.provide(
        SharedLibrary.layerWithoutLoops.pipe(
          Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
          Layer.provideMerge(DbTest),
          Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
        ),
      ),
    ),
  );
};

const GiB = 1024 ** 3;
const GAME = 570;
const OTHER = 400;
const W1 = "w-shared-1";
const W2 = "w-shared-2";
const t0 = new Date("2026-12-11T12:00:00Z");

/** Хранилище `sizeGb` ГиБ (оценка без замера), игры и владелец задач. */
const seed = (sizeGb: number) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* saveCloudSettings({
      ...defaultCloudSettings,
      sharedLibrary: { ...defaultCloudSettings.sharedLibrary, sizeGb },
    });
    yield* db.insert(games).values([
      { appId: GAME, name: "Dota 2" },
      { appId: OTHER, name: "Portal" },
    ]);
    yield* db.insert(user).values({
      id: "u1",
      name: "u1",
      email: "u1@steam.invalid",
      emailVerified: false,
    });
  });

const connectShared = (fake: FakeHub, workerId: string) =>
  connectWorker(fake, workerId, 1, {
    roles: ["worker", "gamestore"],
    library: [],
    sharedLibrary: "ready",
  });

const connectedEvent = (fake: FakeHub, workerId: string): AgentHubEvent => {
  const info = fake.infos.get(workerId);
  if (info === undefined) throw new Error(`${workerId} is not connected`);
  return { _tag: "Connected", ...info, running: [], installs: [] };
};

/** Агент переподключился: `Disconnected`, затем снова `Connected`. */
const reconnect = (fake: FakeHub, workerId: string) =>
  Effect.gen(function* () {
    const library = yield* SharedLibrary;
    const info = fake.infos.get(workerId);
    if (info === undefined) return yield* Effect.die(`${workerId} is offline`);
    fake.infos.delete(workerId);
    yield* library.handle({ _tag: "Disconnected", workerId }, t0);
    fake.infos.set(workerId, info);
    yield* library.handle(connectedEvent(fake, workerId), t0);
  });

/** Задача общего хранилища на `workerId`, уже выданная агенту (`running`). */
const runningSharedJob = (workerId: string, appId: number) =>
  Effect.gen(function* () {
    const jobId = yield* InstallRepo.createJob(
      workerId,
      appId,
      "u1",
      null,
      "shared",
    );
    const claim = yield* InstallRepo.claimNext([workerId], t0);
    expect(claim?.job.id).toBe(jobId);
    return jobId;
  });

const needsSpace = (workerId: string, jobId: string, sizeBytes: number) =>
  Effect.gen(function* () {
    const library = yield* SharedLibrary;
    yield* library.handle(
      {
        _tag: "Report",
        workerId,
        report: { _tag: "InstallNeedsSpace", jobId, sizeBytes },
      },
      t0,
    );
  });

const report = (workerId: string, agentReport: AgentReport) =>
  Effect.gen(function* () {
    const library = yield* SharedLibrary;
    yield* library.handle(
      { _tag: "Report", workerId, report: agentReport },
      t0,
    );
  });

const tick = (now = t0) =>
  Effect.gen(function* () {
    const library = yield* SharedLibrary;
    yield* library.tick(now);
  });

const insertVersion = (v: {
  readonly id: string;
  readonly appId: number;
  readonly sizeBytes: number;
  readonly publishedAt: Date;
  readonly deletingAt?: Date;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sharedVersions).values({
      id: v.id,
      appId: v.appId,
      buildId: `b-${v.id}`,
      path: `games/${v.appId}/b-${v.id}`,
      sizeBytes: v.sizeBytes,
      publishedAt: v.publishedAt,
      deletingAt: v.deletingAt ?? null,
    });
  });

/**
 * `workerId` — облачный сервер общего режима, его замер хранилища снят в `statsAt`:
 * `librarySpace` берёт место из него, а не из оценки по настройкам.
 */
const sharedStats = (
  workerId: string,
  freeBytes: number,
  statsAt: Date,
  totalBytes = 100 * GiB,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(cloudServers)
      .values({
        name: `srv-${workerId}`,
        workerId,
        state: "ready",
        imageId: "img",
        flavorId: "flavor",
        sharedLibrary: true,
      })
      .onConflictDoNothing();
    yield* db
      .update(workers)
      .set({
        statsAt,
        stats: {
          cpuPercent: 0,
          memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
          gpus: [],
          filesystems: [
            {
              purposes: ["sharedLibrary"],
              totalBytes,
              usedBytes: totalBytes - freeBytes,
              freeBytes,
            },
          ],
          uptimeSeconds: 0,
        },
      })
      .where(eq(workers.id, workerId));
  });

const versionRows = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(sharedVersions)
      .orderBy(asc(sharedVersions.id));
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

/** Копия пакета «Из ящика» в общей библиотеке в `placing`; `writerId` — кто её раскладывает. */
const sharedCopy = (writerId: string | null, slug: string) =>
  Effect.gen(function* () {
    const appId = yield* seedOwnGame({ slug, name: slug });
    const pkg = (yield* currentOwnPackages()).find((p) => p.appId === appId);
    if (pkg === undefined) return yield* Effect.die(`no package ${slug}`);
    const copyId = yield* upsertCopy(pkg.versionId, SHARED_PLACE, "placing");
    if (writerId !== null) yield* setCopyWriter(copyId, writerId);
    return copyId;
  });

const copyRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(ownGameCopies)
      .where(eq(ownGameCopies.id, id));
    if (row === undefined) return yield* Effect.die(`no copy ${id}`);
    return row;
  });

const commandsOf = <Tag extends AgentCommand["_tag"]>(
  fake: FakeHub,
  tag: Tag,
) =>
  fake.sent.flatMap(({ workerId, command }) =>
    command._tag === tag
      ? [{ workerId, command: command as Extract<AgentCommand, { _tag: Tag }> }]
      : [],
  );

/** Строки предупреждений `message` и их аннотации (второй аргумент лога). */
const captureWarnings = () => {
  const lines: Array<{ message: unknown; fields: unknown }> = [];
  const logger = Logger.make(({ logLevel, message }) => {
    if (logLevel !== "Warn") return;
    const parts = Array.isArray(message) ? message : [message];
    lines.push({ message: parts[0], fields: parts[1] });
  });
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "Warn"),
    );
  return { lines, provide };
};

describe("SharedLibrary", () => {
  it("grants space and sends PublishInstall", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        yield* connectShared(fake, W2);
        const jobId = yield* runningSharedJob(W1, GAME);

        // Чужой агент место под задачу не просит.
        yield* needsSpace(W2, jobId, 10 * GiB);
        expect((yield* jobRow(jobId)).sharedSpaceBytes).toBeNull();

        yield* needsSpace(W1, jobId, 10 * GiB);
        yield* tick();

        const job = yield* jobRow(jobId);
        expect(job.sharedSpaceBytes).toBe(10 * GiB);
        expect(job.sharedGrantedAt?.toISOString()).toBe(t0.toISOString());
        expect(commandsOf(fake, "PublishInstall")).toEqual([
          { workerId: W1, command: { _tag: "PublishInstall", jobId } },
        ]);
        expect(yield* SharedLibraryRepo.inFlightBytes()).toBe(10 * GiB);

        // Разрешение уже записано: следующий проход его не повторяет.
        yield* tick(at(t0, 2));
        expect(commandsOf(fake, "PublishInstall")).toHaveLength(1);
      }),
    ));

  it("evicts and logs when space is short", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        // Занято 80 из 100 ГиБ: под 10 ГиБ с запасом 20 не хватает 10.
        yield* insertVersion({
          id: "v-old",
          appId: GAME,
          sizeBytes: 50 * GiB,
          publishedAt: at(t0, -200),
        });
        yield* insertVersion({
          id: "v-new",
          appId: OTHER,
          sizeBytes: 30 * GiB,
          publishedAt: at(t0, -100),
        });
        const jobId = yield* runningSharedJob(W1, OTHER);
        yield* needsSpace(W1, jobId, 10 * GiB);

        const warnings = captureWarnings();
        yield* warnings.provide(tick());

        expect(
          warnings.lines.filter((l) => l.message === "Shared library eviction"),
        ).toEqual([
          {
            message: "Shared library eviction",
            fields: {
              appId: GAME,
              buildId: "b-v-old",
              sizeBytes: 50 * GiB,
              lastLaunchAt: null,
              deficitBytes: 10 * GiB,
              jobId,
            },
          },
        ]);
        const rows = yield* versionRows();
        expect(rows.find((r) => r.id === "v-new")?.deletingAt).toBeNull();
        expect(
          rows.find((r) => r.id === "v-old")?.deletingAt?.toISOString(),
        ).toBe(t0.toISOString());
        expect(commandsOf(fake, "DeleteSharedVersion")).toEqual([
          {
            workerId: W1,
            command: {
              _tag: "DeleteSharedVersion",
              versionId: "v-old",
              path: `games/${GAME}/b-v-old`,
            },
          },
        ]);
        expect(commandsOf(fake, "PublishInstall")).toEqual([]);

        // Удаление идёт: ждём его, команда в том же соединении не повторяется.
        yield* tick(at(t0, 2));
        expect(commandsOf(fake, "DeleteSharedVersion")).toHaveLength(1);
        expect(commandsOf(fake, "PublishInstall")).toEqual([]);

        yield* report(W1, { _tag: "SharedVersionDeleted", versionId: "v-old" });
        yield* tick(at(t0, 4));
        expect(commandsOf(fake, "PublishInstall")).toEqual([
          { workerId: W1, command: { _tag: "PublishInstall", jobId } },
        ]);
      }),
    ));

  it("does not evict again from a stale snapshot right after a removal", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        yield* insertVersion({
          id: "v-old",
          appId: GAME,
          sizeBytes: 50 * GiB,
          publishedAt: at(t0, -200),
        });
        yield* insertVersion({
          id: "v-new",
          appId: OTHER,
          sizeBytes: 30 * GiB,
          publishedAt: at(t0, -100),
        });
        // Свободно 10 ГиБ: под 10 ГиБ с запасом 20 не хватает 20.
        yield* sharedStats(W1, 10 * GiB, at(t0, -1));
        const jobId = yield* runningSharedJob(W1, OTHER);
        yield* needsSpace(W1, jobId, 10 * GiB);

        yield* tick();
        const library = yield* SharedLibrary;
        yield* library.handle(
          {
            _tag: "Report",
            workerId: W1,
            report: { _tag: "SharedVersionDeleted", versionId: "v-old" },
          },
          at(t0, 1),
        );
        // Замер ещё снят до удаления: дефицит прежний, но второй версии это не стоит.
        yield* tick(at(t0, 2));
        yield* tick(at(t0, 6));
        expect((yield* versionRows()).map((r) => [r.id, r.deletingAt])).toEqual(
          [["v-new", null]],
        );
        expect(commandsOf(fake, "PublishInstall")).toEqual([]);

        // Свежий замер после окна, места всё ещё нет — вытесняем дальше.
        yield* sharedStats(W1, 10 * GiB, at(t0, 30));
        yield* tick(at(t0, 30));
        expect(
          (yield* versionRows()).map((r) => r.deletingAt?.toISOString()),
        ).toEqual([at(t0, 30).toISOString()]);
      }),
    ));

  it("logs a full library once per job", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        const jobId = yield* runningSharedJob(W1, GAME);
        yield* needsSpace(W1, jobId, 90 * GiB);

        const warnings = captureWarnings();
        yield* warnings.provide(tick());
        yield* warnings.provide(tick(at(t0, 2)));

        expect(
          warnings.lines.filter(
            (l) => l.message === "Shared library full: all versions busy",
          ),
        ).toEqual([
          {
            message: "Shared library full: all versions busy",
            fields: { jobId, needBytes: 90 * GiB },
          },
        ]);
        expect(commandsOf(fake, "PublishInstall")).toEqual([]);
      }),
    ));

  it("resends PublishInstall to a reconnected agent", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        const jobId = yield* runningSharedJob(W1, GAME);
        yield* needsSpace(W1, jobId, 10 * GiB);
        yield* tick();
        expect(commandsOf(fake, "PublishInstall")).toHaveLength(1);

        yield* reconnect(fake, W1);
        yield* tick(at(t0, 2));

        expect(commandsOf(fake, "PublishInstall")).toEqual([
          { workerId: W1, command: { _tag: "PublishInstall", jobId } },
          { workerId: W1, command: { _tag: "PublishInstall", jobId } },
        ]);
        expect(yield* SharedLibraryRepo.inFlightBytes()).toBe(10 * GiB);
        // Задача идёт — сверки нет, иначе её подготовка ушла бы в мусор.
        expect(commandsOf(fake, "SweepSharedLibrary")).toEqual([]);
      }),
    ));

  it("does not sweep while a shared job runs", () =>
    run((fake) =>
      Effect.gen(function* () {
        const library = yield* SharedLibrary;
        yield* seed(100);
        yield* insertVersion({
          id: "v1",
          appId: OTHER,
          sizeBytes: GiB,
          publishedAt: at(t0, -100),
        });
        yield* connectShared(fake, W1);
        const jobId = yield* runningSharedJob(W1, GAME);

        yield* library.handle(connectedEvent(fake, W1), t0);
        expect(commandsOf(fake, "SweepSharedLibrary")).toEqual([]);

        yield* InstallRepo.fail(jobId, "сбой", t0);
        yield* reconnect(fake, W1);
        expect(commandsOf(fake, "SweepSharedLibrary")).toEqual([
          {
            workerId: W1,
            command: {
              _tag: "SweepSharedLibrary",
              keepVersions: [`games/${OTHER}/b-v1`],
              keepRuntimes: [],
              keepStaging: [],
            },
          },
        ]);
      }),
    ));

  it("does not grant while a sweep is in flight", () =>
    run((fake) =>
      Effect.gen(function* () {
        const library = yield* SharedLibrary;
        yield* seed(100);
        yield* insertVersion({
          id: "v1",
          appId: OTHER,
          sizeBytes: GiB,
          publishedAt: at(t0, -100),
        });
        yield* connectShared(fake, W1);
        yield* library.handle(connectedEvent(fake, W1), t0);
        expect(commandsOf(fake, "SweepSharedLibrary")).toHaveLength(1);

        const jobId = yield* runningSharedJob(W1, GAME);
        yield* needsSpace(W1, jobId, 10 * GiB);
        yield* tick();
        expect(commandsOf(fake, "PublishInstall")).toEqual([]);
        expect((yield* jobRow(jobId)).sharedGrantedAt).toBeNull();

        // Итог сверки: файлов версии нет — строка уходит, разрешения снова выдаются.
        yield* report(W1, {
          _tag: "SharedLibrarySwept",
          missing: [`games/${OTHER}/b-v1`],
        });
        expect(yield* versionRows()).toEqual([]);
        yield* tick(at(t0, 2));
        expect(commandsOf(fake, "PublishInstall")).toEqual([
          { workerId: W1, command: { _tag: "PublishInstall", jobId } },
        ]);
      }),
    ));

  it("clears the sweep when the sweeping agent disconnects", () =>
    run((fake) =>
      Effect.gen(function* () {
        const library = yield* SharedLibrary;
        yield* seed(100);
        yield* connectShared(fake, W1);
        yield* connectShared(fake, W2);
        yield* library.handle(connectedEvent(fake, W1), t0);
        expect(commandsOf(fake, "SweepSharedLibrary")).toHaveLength(1);

        fake.infos.delete(W1);
        yield* library.handle({ _tag: "Disconnected", workerId: W1 }, t0);
        const jobId = yield* runningSharedJob(W2, GAME);
        yield* needsSpace(W2, jobId, 10 * GiB);
        yield* tick();
        expect(commandsOf(fake, "PublishInstall")).toEqual([
          { workerId: W2, command: { _tag: "PublishInstall", jobId } },
        ]);
      }),
    ));

  it("skips versions with delete errors from automatic eviction", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        // Two versions; first will fail to delete.
        yield* insertVersion({
          id: "v-fail1",
          appId: GAME,
          sizeBytes: 50 * GiB,
          publishedAt: at(t0, -200),
        });
        yield* insertVersion({
          id: "v-fallback",
          appId: OTHER,
          sizeBytes: 30 * GiB,
          publishedAt: at(t0, -100),
        });
        const jobId = yield* runningSharedJob(W1, OTHER);
        yield* needsSpace(W1, jobId, 10 * GiB);

        // First tick: evicts v-fail1.
        yield* tick();
        expect(
          commandsOf(fake, "DeleteSharedVersion").map(
            (c) => c.command.versionId,
          ),
        ).toEqual(["v-fail1"]);

        // Delete fails: v-fail1 now has deleteError set, deletingAt cleared.
        yield* report(W1, {
          _tag: "SharedVersionDeleteFailed",
          versionId: "v-fail1",
          reason: "EACCES",
        });
        let rows = yield* versionRows();
        expect(rows.find((r) => r.id === "v-fail1")?.deleteError).toBe(
          "EACCES",
        );
        expect(rows.find((r) => r.id === "v-fail1")?.deletingAt).toBeNull();

        // Second tick: does NOT re-evict v-fail1, tries v-fallback instead.
        yield* tick(at(t0, 2));
        const deletes = commandsOf(fake, "DeleteSharedVersion").map(
          (c) => c.command.versionId,
        );
        expect(deletes).toEqual(["v-fail1", "v-fallback"]);
        rows = yield* versionRows();
        expect(rows.find((r) => r.id === "v-fail1")?.deleteError).toBe(
          "EACCES",
        );
      }),
    ));

  it("removes version row on SharedVersionDeleted", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        yield* insertVersion({
          id: "v-gone",
          appId: GAME,
          sizeBytes: GiB,
          publishedAt: at(t0, -200),
          deletingAt: at(t0, -10),
        });
        yield* insertVersion({
          id: "v-failed",
          appId: OTHER,
          sizeBytes: GiB,
          publishedAt: at(t0, -100),
          deletingAt: at(t0, -5),
        });
        yield* tick();
        expect(
          commandsOf(fake, "DeleteSharedVersion").map(
            (c) => c.command.versionId,
          ),
        ).toEqual(["v-gone", "v-failed"]);

        yield* report(W1, {
          _tag: "SharedVersionDeleted",
          versionId: "v-gone",
        });
        yield* report(W1, {
          _tag: "SharedVersionDeleteFailed",
          versionId: "v-failed",
          reason: "EBUSY",
        });

        const rows = yield* versionRows();
        expect(rows.map((r) => r.id)).toEqual(["v-failed"]);
        expect(rows[0]?.deletingAt).toBeNull();
        expect(rows[0]?.deleteError).toBe("EBUSY");
      }),
    ));

  it("sends DeleteSharedVersion again on a new connection", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectWorker(fake, W2, 1, {
          roles: ["worker", "gamestore"],
          library: [],
          sharedLibrary: "unavailable",
        });
        yield* connectShared(fake, W1);
        yield* insertVersion({
          id: "v-gone",
          appId: GAME,
          sizeBytes: GiB,
          publishedAt: at(t0, -200),
          deletingAt: at(t0, -10),
        });
        yield* tick();
        yield* reconnect(fake, W1);
        yield* tick(at(t0, 2));
        // Только агенту с готовым хранилищем; после переподключения — снова.
        expect(commandsOf(fake, "DeleteSharedVersion")).toEqual([
          {
            workerId: W1,
            command: {
              _tag: "DeleteSharedVersion",
              versionId: "v-gone",
              path: `games/${GAME}/b-v-gone`,
            },
          },
          {
            workerId: W1,
            command: {
              _tag: "DeleteSharedVersion",
              versionId: "v-gone",
              path: `games/${GAME}/b-v-gone`,
            },
          },
        ]);
      }),
    ));
});

describe("SharedLibrary: пакеты «Из ящика»", () => {
  it("копия ждёт резерва, пока идёт установка, и получает разрешение один раз", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        yield* connectShared(fake, W2);
        // Свободно 55 ГиБ: за вычетом установки в полёте (15 ГиБ) — 40 ГиБ.
        yield* sharedStats(W1, 55 * GiB, at(t0, -1));
        const jobId = yield* runningSharedJob(W1, GAME);
        yield* needsSpace(W1, jobId, 15 * GiB);
        yield* tick();
        expect(commandsOf(fake, "PublishInstall")).toHaveLength(1);

        const copyId = yield* sharedCopy(W2, "soh");
        yield* requestCopySpace(copyId, 30 * GiB, at(t0, 1));
        // 30 ГиБ влезли бы в 40, но с резервом 20 ГиБ — нет.
        yield* tick(at(t0, 2));
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([]);
        expect((yield* copyRow(copyId)).spaceGrantedAt).toBeNull();
        expect(yield* SharedLibraryRepo.inFlightBytes()).toBe(15 * GiB);

        yield* InstallRepo.fail(jobId, "сбой", at(t0, 3));
        yield* tick(at(t0, 4));
        // Разрешение — только писателю копии, не всем серверам общего режима.
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([
          { workerId: W2, command: { _tag: "GrantOwnGameSpace", copyId } },
        ]);
        expect((yield* copyRow(copyId)).spaceGrantedAt?.toISOString()).toBe(
          at(t0, 4).toISOString(),
        );
        expect(yield* SharedLibraryRepo.inFlightBytes()).toBe(30 * GiB);

        yield* tick(at(t0, 6));
        expect(commandsOf(fake, "GrantOwnGameSpace")).toHaveLength(1);
      }),
    ));

  it("установки и копии ждут места в одной очереди по времени запроса", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seed(100);
        yield* connectShared(fake, W1);
        yield* connectShared(fake, W2);
        // Свободно 55 ГиБ: каждая заявка влезает с резервом, обе вместе — нет.
        yield* sharedStats(W1, 55 * GiB, at(t0, -1));
        const jobId = yield* runningSharedJob(W1, GAME);
        yield* db
          .update(installJobs)
          .set({ createdAt: at(t0, 5) })
          .where(eq(installJobs.id, jobId));
        yield* needsSpace(W1, jobId, 10 * GiB);
        const copyId = yield* sharedCopy(W2, "soh");
        yield* requestCopySpace(copyId, 30 * GiB, t0);

        expect(yield* SharedLibraryRepo.pendingSpace()).toEqual([
          { copyId, workerId: W2, sizeBytes: 30 * GiB },
          { jobId, workerId: W1, sizeBytes: 10 * GiB },
        ]);
        yield* tick(at(t0, 10));
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([
          { workerId: W2, command: { _tag: "GrantOwnGameSpace", copyId } },
        ]);
        expect(commandsOf(fake, "PublishInstall")).toEqual([]);
        expect((yield* jobRow(jobId)).sharedGrantedAt).toBeNull();
      }),
    ));

  it("копия без писателя разрешения не получает", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        const copyId = yield* sharedCopy(null, "soh");
        yield* requestCopySpace(copyId, 5 * GiB, t0);

        yield* tick();
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([]);
        expect((yield* copyRow(copyId)).spaceGrantedAt).toBeNull();
      }),
    ));

  it("готовые копии занимают место, но не вытесняются", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        const copyId = yield* sharedCopy(W1, "soh");
        yield* requestCopySpace(copyId, 50 * GiB, at(t0, -300));
        yield* setCopyState(copyId, "ready");
        yield* insertVersion({
          id: "v-old",
          appId: OTHER,
          sizeBytes: 30 * GiB,
          publishedAt: at(t0, -100),
        });
        expect(yield* SharedLibraryRepo.librarySpace(t0)).toEqual({
          totalBytes: 100 * GiB,
          usedBytes: 80 * GiB,
          freeBytes: 20 * GiB,
          measured: false,
        });

        // Под 10 ГиБ с резервом не хватает 10: уходит версия Steam, пакет остаётся.
        const jobId = yield* runningSharedJob(W1, GAME);
        yield* needsSpace(W1, jobId, 10 * GiB);
        yield* tick();
        expect(
          commandsOf(fake, "DeleteSharedVersion").map(
            (c) => c.command.versionId,
          ),
        ).toEqual(["v-old"]);
        expect(commandsOf(fake, "RemoveOwnGame")).toEqual([]);
        expect(yield* copyRow(copyId)).toMatchObject({
          state: "ready",
          spaceBytes: 50 * GiB,
        });
      }),
    ));

  it("копия, которой не хватит места, ждёт, а о полной библиотеке пишется один раз", () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* seed(100);
        yield* connectShared(fake, W1);
        const copyId = yield* sharedCopy(W1, "soh");
        yield* requestCopySpace(copyId, 90 * GiB, t0);

        const warnings = captureWarnings();
        yield* warnings.provide(tick());
        yield* warnings.provide(tick(at(t0, 2)));

        expect(
          warnings.lines.filter(
            (l) => l.message === "Shared library full: all versions busy",
          ),
        ).toEqual([
          {
            message: "Shared library full: all versions busy",
            fields: { copyId, needBytes: 90 * GiB },
          },
        ]);
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([]);
      }),
    ));

  it("сверка не начинается, пока копия с разрешением раскладывается", () =>
    run((fake) =>
      Effect.gen(function* () {
        const library = yield* SharedLibrary;
        yield* seed(100);
        yield* connectShared(fake, W1);
        const copyId = yield* sharedCopy(W1, "soh");
        yield* requestCopySpace(copyId, 5 * GiB, t0);
        yield* tick();
        expect(commandsOf(fake, "GrantOwnGameSpace")).toHaveLength(1);

        yield* library.handle(connectedEvent(fake, W1), t0);
        expect(commandsOf(fake, "SweepSharedLibrary")).toEqual([]);

        yield* setCopyState(copyId, "ready");
        yield* reconnect(fake, W1);
        expect(commandsOf(fake, "SweepSharedLibrary")).toHaveLength(1);
      }),
    ));
});
