// Планировщик в режиме общей библиотеки: размещение на любом сервере с готовой библиотекой,
// одна задача установки в хранилище на игру и слои `StartSession.shared`.
import { describe, expect, it } from "bun:test";
import {
  cloudServers,
  Db,
  egsGames,
  epicAccounts,
  games,
  installJobs,
  saveEgsSettings,
  sessions,
  sharedVersions,
} from "@cg/db";
import type { AgentCommand, AgentRoles } from "@cg/rpc";
import { asc, eq } from "drizzle-orm";
import { Effect } from "effect";
import * as InstallRepo from "../../src/installs/InstallRepo";
import * as Scheduler from "../../src/scheduler/Scheduler";
import {
  at,
  connectWorker,
  type FakeHub,
  insertSession,
  like,
  run,
  seedUsers,
} from "../support";

/** Steam-игра, которой нет ни в одной библиотеке серверов. */
const PORTAL = 400;

/** appId каталога EGS в тестах (диапазон `isEgsAppId`). */
const EGS_APP = 1_800_000_321;

const GAME_SERVER: AgentRoles = ["worker", "gamestore"];

/**
 * Облачный сервер в режиме общей библиотеки (`cloud_servers.shared_library`), подключён без
 * игр в своей библиотеке; `library` — что агент сообщил об общей библиотеке (`null` — агент
 * без неё).
 */
const sharedServer = (
  fake: FakeHub,
  workerId: string,
  library: "ready" | "unavailable" | null = "ready",
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* connectWorker(fake, workerId, 1, {
      roles: GAME_SERVER,
      library: [],
      ...(library !== null && { sharedLibrary: library }),
    });
    yield* db.insert(cloudServers).values({
      name: `sel-${workerId}`,
      state: "ready",
      imageId: "img-1",
      flavorId: "3101",
      workerId,
      sharedLibrary: true,
    });
  });

const seedGame = (appId: number, name: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(games).values({ appId, name }).onConflictDoNothing();
  });

const insertVersion = (v: {
  readonly id: string;
  readonly appId: number;
  readonly buildId: string;
  readonly publishedAt: Date;
  readonly deletingAt?: Date;
  readonly egsCatalogBuild?: string;
  readonly prefixProton?: string;
  readonly runtimes?: Array<string>;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(sharedVersions).values({
      id: v.id,
      appId: v.appId,
      buildId: v.buildId,
      path: `games/${v.appId}/${v.buildId}`,
      sizeBytes: 1000,
      publishedAt: v.publishedAt,
      deletingAt: v.deletingAt ?? null,
      egsCatalogBuild: v.egsCatalogBuild ?? null,
      prefixProton: v.prefixProton ?? null,
      runtimes: v.runtimes ?? [],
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

/** `StartSession`, отправленный агенту `workerId`. */
const startOn = (fake: FakeHub, workerId: string) => {
  const found = fake.sent.find(
    (s) => s.workerId === workerId && s.command._tag === "StartSession",
  );
  if (found === undefined) throw new Error(`no StartSession on ${workerId}`);
  return found.command as Extract<AgentCommand, { _tag: "StartSession" }>;
};

describe("scheduler: shared game library", () => {
  it("places on any shared server when a fresh version exists", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        yield* sharedServer(fake, "sh-a");
        yield* insertVersion({
          id: "v1",
          appId: PORTAL,
          buildId: "b1",
          publishedAt: at(t0, -60),
          prefixProton: "proton-9",
          runtimes: ["runtimes/1628350/20"],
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
          workerId: "sh-a",
          slot: 0,
          sharedVersionId: "v1",
          installJobId: null,
        });
        expect(yield* jobs()).toEqual([]);
        expect(startOn(fake, "sh-a").shared).toEqual({
          version: `games/${PORTAL}/b1/steamapps`,
          prefix: {
            path: `games/${PORTAL}/b1/prefix`,
            protonBuild: "proton-9",
          },
          runtimes: ["runtimes/1628350/20/steamapps"],
        });
      }),
    ));

  it("second session joins the shared job and reserves its own server", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u1", "u2");
        yield* seedGame(PORTAL, "Portal");
        yield* sharedServer(fake, "sh-a");
        yield* sharedServer(fake, "sh-b");
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -10),
        });
        yield* insertSession({
          id: "s2",
          userId: "u2",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const all = yield* jobs();
        expect(all).toHaveLength(1);
        const job = all[0]!;
        like(job, {
          appId: PORTAL,
          workerId: "sh-a",
          userId: "u1",
          library: "shared",
          state: "queued",
        });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: job.id,
          reservedWorkerId: "sh-a",
          reservedSlot: 0,
        });
        like(yield* sessionRow("s2"), {
          state: "installing",
          installJobId: job.id,
          reservedWorkerId: "sh-b",
          reservedSlot: 0,
        });

        const t1 = at(t0, 60);
        yield* InstallRepo.finish(
          "sh-a",
          job.id,
          {
            sizeBytes: 1000,
            buildId: "b1",
            shared: { path: `games/${PORTAL}/b1`, prefix: null, runtimes: [] },
          },
          t1,
        );
        yield* Scheduler.tick(t1);

        const [version] = yield* db
          .select({ id: sharedVersions.id })
          .from(sharedVersions);
        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "sh-a",
          slot: 0,
          sharedVersionId: version!.id,
        });
        like(yield* sessionRow("s2"), {
          state: "starting",
          workerId: "sh-b",
          slot: 0,
          sharedVersionId: version!.id,
        });
        expect(startOn(fake, "sh-a").shared?.version).toBe(
          `games/${PORTAL}/b1/steamapps`,
        );
        expect(startOn(fake, "sh-b").shared?.version).toBe(
          `games/${PORTAL}/b1/steamapps`,
        );
      }),
    ));

  it("excludes shared-mode server without ready library", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        yield* sharedServer(fake, "sh-a", "unavailable");
        // Агент без общей библиотеки (старый) на сервере в общем режиме.
        yield* sharedServer(fake, "sh-b", null);
        yield* connectWorker(fake, "w-own", 1, {
          roles: GAME_SERVER,
          library: [],
        });
        yield* insertVersion({
          id: "v1",
          appId: PORTAL,
          buildId: "b1",
          publishedAt: at(t0, -60),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const all = yield* jobs();
        expect(all).toHaveLength(1);
        like(all[0], { workerId: "w-own", library: null });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: all[0]!.id,
          reservedWorkerId: "w-own",
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("stale egs shared version triggers a new shared install", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* saveEgsSettings({ enabled: true });
        yield* seedUsers("u1");
        yield* seedGame(EGS_APP, "Egs game");
        yield* db.insert(egsGames).values({
          appId: EGS_APP,
          appName: "mytown",
          namespace: "ns",
          catalogItemId: "cat",
          title: "Egs game",
          buildVersion: "2",
        });
        yield* db.insert(epicAccounts).values({
          userId: "u1",
          accountId: "acc-1",
          displayName: "Hero",
          sealed: "irrelevant-for-this-test",
          refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
          state: "ok",
        });
        yield* sharedServer(fake, "sh-a");
        yield* insertVersion({
          id: "v-old",
          appId: EGS_APP,
          buildId: "1",
          egsCatalogBuild: "1",
          publishedAt: at(t0, -60),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: EGS_APP,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const all = yield* jobs();
        expect(all).toHaveLength(1);
        like(all[0], {
          appId: EGS_APP,
          workerId: "sh-a",
          library: "shared",
          egsCatalogBuild: "2",
        });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: all[0]!.id,
          reservedWorkerId: "sh-a",
          sharedVersionId: null,
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("no shared install while a version of the game is deleting", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        yield* sharedServer(fake, "sh-a");
        yield* insertVersion({
          id: "v1",
          appId: PORTAL,
          buildId: "b1",
          publishedAt: at(t0, -60),
          deletingAt: at(t0, -1),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        expect(yield* jobs()).toEqual([]);
        like(yield* sessionRow("s1"), {
          state: "queued",
          installJobId: null,
          reservedWorkerId: null,
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("prefix omitted from mount when version has no template", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* seedGame(PORTAL, "Portal");
        yield* sharedServer(fake, "sh-a");
        yield* insertVersion({
          id: "v1",
          appId: PORTAL,
          buildId: "b1",
          publishedAt: at(t0, -60),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const shared = startOn(fake, "sh-a").shared;
        expect(shared).toEqual({
          version: `games/${PORTAL}/b1/steamapps`,
          runtimes: [],
        });
        expect(shared !== undefined && "prefix" in shared).toBe(false);
      }),
    ));

  it("local install does not join a shared job on a non-shared server", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u0", "u1");
        yield* seedGame(PORTAL, "Portal");
        yield* connectWorker(fake, "w-x", 1, {
          roles: GAME_SERVER,
          library: [],
        });
        yield* connectWorker(fake, "w-y", 1, {
          roles: GAME_SERVER,
          library: [],
        });
        // Задача хранилища, оставшаяся на сервере, который уже не в общем режиме.
        yield* db.insert(installJobs).values({
          id: "job-shared",
          appId: PORTAL,
          userId: "u0",
          workerId: "w-x",
          library: "shared",
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          appId: PORTAL,
          createdAt: at(t0, -5),
        });

        yield* Scheduler.tick(t0);

        const local = (yield* jobs()).filter((j) => j.id !== "job-shared");
        expect(local).toHaveLength(1);
        like(local[0], { workerId: "w-y", library: null });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: local[0]!.id,
          reservedWorkerId: "w-y",
        });
      }),
    ));
});
