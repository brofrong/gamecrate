// Раскладка пакетов «Из ящика» по местам: команды агентам, отчёты, смена версии и удаление игры.
import { describe, expect, it } from "bun:test";
import {
  cloudServers,
  Db,
  games,
  ownGameCopies,
  ownGames,
  ownGameVersions,
  retireWorker,
  saveCloudSettings,
  sessions,
  workers,
} from "@cg/db";
import { DbTest, seedOwnGame } from "@cg/db/test";
import {
  type AgentCommand,
  type AgentReport,
  defaultCloudSettings,
  OWN_GAMES_CAPABILITY,
  type OwnGamePackage,
  ownGameDeletedReason,
} from "@cg/rpc";
import { and, asc, eq } from "drizzle-orm";
import {
  Effect,
  Layer,
  Logger,
  Option,
  Redacted,
  References,
  type Scope,
} from "effect";
import { AgentHub, type AgentHubEvent } from "../../src/agents/AgentHub";
import { OrchestratorConfig } from "../../src/config";
import { OwnGamePlacer } from "../../src/ownGames/OwnGamePlacer";
import {
  PackageLinks,
  type PackageLinksRecord,
  testPackageUrl,
} from "../../src/ownGames/PackageLinks";
import {
  at,
  connectWorker,
  type FakeHub,
  insertSession,
  makeFakeHub,
  seedUsers,
  testOrchestratorConfigValues,
} from "../support";

type Env = Db | AgentHub | OwnGamePlacer | Scope.Scope;

const run = <A, E>(
  body: (fake: FakeHub, links: PackageLinksRecord) => Effect.Effect<A, E, Env>,
  linksLayer?: Layer.Layer<PackageLinks>,
) => {
  const fake = makeFakeHub();
  const links: PackageLinksRecord = { deleted: [] };
  return Effect.runPromise(
    Effect.scoped(body(fake, links)).pipe(
      Effect.provideService(References.MinimumLogLevel, "Error"),
      Effect.provide(
        OwnGamePlacer.layerWithoutLoops.pipe(
          Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
          Layer.provide(linksLayer ?? PackageLinks.test(links)),
          Layer.provideMerge(DbTest),
          Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn")),
        ),
      ),
    ),
  );
};

const t0 = new Date("2026-12-14T12:00:00Z");
const W1 = "w-own-1";
const W2 = "w-own-2";
const S1 = "sel-own-1";
const S2 = "sel-own-2";

/** Игра `soh` версии 1, Dota 2 и игрок u1. */
const seed = () =>
  Effect.gen(function* () {
    yield* seedUsers("u1");
    return yield* seedOwnGame({ slug: "soh", name: "SoH", published: true });
  });

const versionRow = (appId: number, version: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ id: ownGameVersions.id, objectKey: ownGameVersions.objectKey })
      .from(ownGameVersions)
      .where(
        and(
          eq(ownGameVersions.appId, appId),
          eq(ownGameVersions.version, version),
        ),
      );
    if (row === undefined) return yield* Effect.die(`нет версии ${version}`);
    return row;
  });

/** Новая версия; готовая становится текущей, как после `markReady` в api. */
const addVersion = (
  appId: number,
  version: string,
  seq: number,
  state: "ready" | "uploading" = "ready",
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const id = crypto.randomUUID();
    const objectKey = `packages/${appId}/${id}.tar.gz`;
    yield* db.insert(ownGameVersions).values({
      id,
      appId,
      seq,
      version,
      objectKey,
      format: "tar.gz",
      fileName: "soh.tar.gz",
      sizeBytes: 2048,
      sha256: state === "ready" ? "1".repeat(64) : null,
      state,
      uploadedAt: state === "ready" ? t0 : null,
    });
    if (state === "ready")
      yield* db
        .update(ownGames)
        .set({ version })
        .where(eq(ownGames.appId, appId));
    return { id, objectKey };
  });

/** Свой сервер, который умеет раскладку и сообщает пакеты (`stats.ownGames`). */
const connectPlace = (
  fake: FakeHub,
  workerId: string,
  ownGames: ReadonlyArray<OwnGamePackage> = [],
) =>
  connectWorker(fake, workerId, 1, {
    library: [],
    capabilities: [OWN_GAMES_CAPABILITY],
    ownGames,
  });

/** Облачный сервер общего режима с готовой общей библиотекой. */
const connectShared = (fake: FakeHub, workerId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* connectWorker(fake, workerId, 1, {
      library: [],
      capabilities: [OWN_GAMES_CAPABILITY],
      ownGames: [],
      sharedLibrary: "ready",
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

const connectedEvent = (fake: FakeHub, workerId: string): AgentHubEvent => {
  const info = fake.infos.get(workerId);
  if (info === undefined) throw new Error(`${workerId} is not connected`);
  return { _tag: "Connected", ...info, running: [], installs: [] };
};

const reconnect = (fake: FakeHub, workerId: string) =>
  Effect.gen(function* () {
    const placer = yield* OwnGamePlacer;
    const info = fake.infos.get(workerId);
    if (info === undefined) return yield* Effect.die(`${workerId} is offline`);
    fake.infos.delete(workerId);
    yield* placer.handle({ _tag: "Disconnected", workerId }, t0);
    fake.infos.set(workerId, info);
    yield* placer.handle(connectedEvent(fake, workerId), t0);
  });

const disconnect = (fake: FakeHub, workerId: string) =>
  Effect.gen(function* () {
    const placer = yield* OwnGamePlacer;
    fake.infos.delete(workerId);
    yield* placer.handle({ _tag: "Disconnected", workerId }, t0);
  });

const report = (workerId: string, agentReport: AgentReport) =>
  Effect.gen(function* () {
    const placer = yield* OwnGamePlacer;
    yield* placer.handle({ _tag: "Report", workerId, report: agentReport }, t0);
  });

const tick = (now = t0) =>
  Effect.gen(function* () {
    const placer = yield* OwnGamePlacer;
    yield* placer.tick(now);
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

const copies = () =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: ownGameCopies.id,
        versionId: ownGameCopies.versionId,
        place: ownGameCopies.place,
        state: ownGameCopies.state,
        error: ownGameCopies.error,
        writerId: ownGameCopies.writerId,
        spaceBytes: ownGameCopies.spaceBytes,
        spaceGrantedAt: ownGameCopies.spaceGrantedAt,
      })
      .from(ownGameCopies)
      .orderBy(asc(ownGameCopies.place), asc(ownGameCopies.updatedAt));
  });

const copyAt = (versionId: string, place: string) =>
  Effect.gen(function* () {
    const row = (yield* copies()).find(
      (c) => c.versionId === versionId && c.place === place,
    );
    if (row === undefined)
      return yield* Effect.die(`нет копии ${versionId} на ${place}`);
    return row;
  });

/** Сессия игры на `workerId`, держащая слот 0. */
const playingOn = (id: string, appId: number, workerId: string) =>
  insertSession({
    id,
    userId: "u1",
    appId,
    state: "playing",
    workerId,
    slot: 0,
  });

const releaseSlot = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sessions)
      .set({ state: "ended", endedAt: t0, slotReleasedAt: t0 })
      .where(eq(sessions.id, id));
  });

const captureLogs = () => {
  const lines: Array<{ level: string; text: string }> = [];
  const logger = Logger.make(({ logLevel, message }) => {
    lines.push({ level: logLevel, text: JSON.stringify(message) });
  });
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provide(Logger.layer([logger])),
      Effect.provideService(References.MinimumLogLevel, "Debug"),
    );
  return { lines, provide };
};

describe("OwnGamePlacer: placement", () => {
  it("sends PlaceOwnGame to every place once and again after a reconnect", () =>
    run((fake) =>
      Effect.gen(function* () {
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1);
        yield* connectPlace(fake, W2);
        // Агент без раскладки и сервер только для установок команд не получают.
        yield* connectWorker(fake, "w-old-agent", 1, {
          library: [],
          ownGames: [],
        });
        yield* connectWorker(fake, "w-store", 1, {
          library: [],
          roles: ["gamestore"],
          capabilities: [OWN_GAMES_CAPABILITY],
          ownGames: [],
        });

        yield* tick();

        const places = commandsOf(fake, "PlaceOwnGame");
        expect(places.map((p) => p.workerId)).toEqual([W1, W2]);
        const first = places[0]!.command;
        expect({ ...first, url: Redacted.value(first.url) }).toEqual({
          _tag: "PlaceOwnGame",
          copyId: (yield* copyAt(v1.id, W1)).id,
          slug: "soh",
          version: "1",
          url: testPackageUrl(v1.objectKey),
          sizeBytes: 1024,
          sha256: "0".repeat(64),
          format: "tar.gz",
          command: "",
          target: "local",
        });
        expect(
          (yield* copies()).map((c) => [c.place, c.state, c.writerId]),
        ).toEqual([
          [W1, "placing", W1],
          [W2, "placing", W2],
        ]);

        yield* tick(at(t0, 5));
        expect(commandsOf(fake, "PlaceOwnGame")).toHaveLength(2);

        yield* reconnect(fake, W1);
        yield* tick(at(t0, 10));
        const after = commandsOf(fake, "PlaceOwnGame");
        expect(after.map((p) => p.workerId)).toEqual([W1, W2, W1]);
        expect(after[2]!.command.copyId).toBe(first.copyId);
      }),
    ));

  it("a package the worker already reports is ready without a command", () =>
    run((fake) =>
      Effect.gen(function* () {
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1, [{ slug: "soh", version: "1" }]);

        yield* tick();

        expect(fake.sent).toEqual([]);
        expect(yield* copyAt(v1.id, W1)).toMatchObject({
          state: "ready",
          writerId: null,
        });
      }),
    ));

  it("reports move the copy; a failed copy waits for «Повторить»", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1);
        yield* connectPlace(fake, W2);
        yield* tick();
        const copyId = (yield* copyAt(v1.id, W1)).id;

        // Отчёт о чужой копии от другого агента не считается.
        yield* report(W2, {
          _tag: "OwnGamePlaceFailed",
          copyId,
          reason: "чужой",
        });
        expect((yield* copyAt(v1.id, W1)).state).toBe("placing");

        yield* report(W1, {
          _tag: "OwnGamePlaceFailed",
          copyId,
          reason: "Нет файла запуска run",
        });
        expect(yield* copyAt(v1.id, W1)).toMatchObject({
          state: "failed",
          error: "Нет файла запуска run",
        });
        yield* tick(at(t0, 5));
        expect(
          commandsOf(fake, "PlaceOwnGame").filter((p) => p.workerId === W1),
        ).toHaveLength(1);

        // «Повторить» в админке (`retryOwnGameCopy`).
        yield* db
          .update(ownGameCopies)
          .set({ state: "placing", error: null, writerId: null })
          .where(eq(ownGameCopies.id, copyId));
        yield* tick(at(t0, 10));
        expect(
          commandsOf(fake, "PlaceOwnGame").filter((p) => p.workerId === W1),
        ).toHaveLength(2);

        yield* report(W1, { _tag: "OwnGamePlaced", copyId });
        expect(yield* copyAt(v1.id, W1)).toMatchObject({
          state: "ready",
          error: null,
        });
      }),
    ));

  it("на сервер в обслуживании новая версия не идёт, его копия остаётся", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1, [{ slug: "soh", version: "1" }]);
        yield* tick();
        yield* db
          .update(workers)
          .set({ draining: true })
          .where(eq(workers.id, W1));
        yield* connectPlace(fake, W2);
        yield* tick();
        expect(commandsOf(fake, "PlaceOwnGame").map((p) => p.workerId)).toEqual(
          [W2],
        );
        expect((yield* copyAt(v1.id, W1)).state).toBe("ready");
        expect(commandsOf(fake, "RemoveOwnGame")).toEqual([]);

        const v2 = yield* addVersion(appId, "2", 2);
        yield* tick(at(t0, 5));
        expect(
          commandsOf(fake, "PlaceOwnGame").map((p) => [
            p.workerId,
            p.command.version,
          ]),
        ).toEqual([
          [W2, "1"],
          [W2, "2"],
        ]);
        expect(
          (yield* copies()).filter(
            (c) => c.versionId === v2.id && c.place === W1,
          ),
        ).toEqual([]);
      }),
    ));

  it("drops copies of places that are no longer workers", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1);
        yield* db
          .insert(ownGameCopies)
          .values({ versionId: v1.id, place: "w-gone", state: "ready" });

        yield* tick();

        expect((yield* copies()).map((c) => c.place)).toEqual([W1]);
      }),
    ));

  it("never puts the presigned URL into rows or logs", () =>
    run((fake) =>
      Effect.gen(function* () {
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1);
        // Агент не на связи: команда не уходит, проход это логирует.
        yield* connectPlace(fake, W2);
        fake.state.refuse = (workerId) => workerId === W2;
        const logs = captureLogs();

        yield* logs.provide(tick());

        expect(commandsOf(fake, "PlaceOwnGame")).toHaveLength(1);
        const url = testPackageUrl(v1.objectKey);
        expect(JSON.stringify(yield* copies())).not.toContain(url);
        expect(logs.lines.length).toBeGreaterThan(0);
        for (const line of logs.lines) expect(line.text).not.toContain(url);
      }),
    ));
});

describe("OwnGamePlacer: shared library", () => {
  it("one writer per shared copy; re-picked only after it disconnects", () =>
    run((fake) =>
      Effect.gen(function* () {
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectShared(fake, S1);
        yield* connectShared(fake, S2);

        yield* tick();

        // Серверы общего режима — не свои места: копия только одна, общая.
        expect((yield* copies()).map((c) => c.place)).toEqual(["shared"]);
        const placed = commandsOf(fake, "PlaceOwnGame");
        expect(placed.map((p) => [p.workerId, p.command.target])).toEqual([
          [S1, "shared"],
        ]);
        const copyId = placed[0]!.command.copyId;

        // Запрос места от того, кому команда не уходила, не записывается.
        yield* report(S2, {
          _tag: "OwnGameNeedsSpace",
          copyId,
          sizeBytes: 5000,
        });
        expect((yield* copyAt(v1.id, "shared")).spaceBytes).toBeNull();

        yield* reconnect(fake, S2);
        yield* tick(at(t0, 5));
        expect(commandsOf(fake, "PlaceOwnGame")).toHaveLength(1);

        yield* report(S1, {
          _tag: "OwnGameNeedsSpace",
          copyId,
          sizeBytes: 5000,
        });
        expect(yield* copyAt(v1.id, "shared")).toMatchObject({
          writerId: S1,
          spaceBytes: 5000,
        });

        yield* disconnect(fake, S1);
        yield* tick(at(t0, 10));
        const after = commandsOf(fake, "PlaceOwnGame");
        expect(after.map((p) => p.workerId)).toEqual([S1, S2]);
        expect(after[1]!.command.copyId).toBe(copyId);
        // Запрос и разрешение места были у прежнего писателя.
        expect(yield* copyAt(v1.id, "shared")).toMatchObject({
          state: "placing",
          writerId: S2,
          spaceBytes: null,
        });
      }),
    ));

  it("a tick does not reset a copy that is already placing", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectShared(fake, S1);
        yield* tick();
        const copyId = (yield* copyAt(v1.id, "shared")).id;
        yield* report(S1, {
          _tag: "OwnGameNeedsSpace",
          copyId,
          sizeBytes: 5000,
        });
        yield* db
          .update(ownGameCopies)
          .set({ spaceGrantedAt: t0 })
          .where(eq(ownGameCopies.id, copyId));

        yield* tick(at(t0, 5));
        yield* reconnect(fake, S1);
        yield* tick(at(t0, 10));

        expect(yield* copyAt(v1.id, "shared")).toMatchObject({
          id: copyId,
          state: "placing",
          writerId: S1,
          spaceBytes: 5000,
          spaceGrantedAt: t0,
        });
      }),
    ));

  it("a repeated space request of a granted copy gets the grant again", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectShared(fake, S1);
        yield* tick();
        const copyId = (yield* copyAt(v1.id, "shared")).id;
        yield* report(S1, {
          _tag: "OwnGameNeedsSpace",
          copyId,
          sizeBytes: 5000,
        });
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([]);
        yield* db
          .update(ownGameCopies)
          .set({ spaceGrantedAt: t0 })
          .where(eq(ownGameCopies.id, copyId));

        // Разрешение потерялось при переподключении: агент спрашивает снова.
        yield* report(S1, {
          _tag: "OwnGameNeedsSpace",
          copyId,
          sizeBytes: 5000,
        });
        expect(commandsOf(fake, "GrantOwnGameSpace")).toEqual([
          { workerId: S1, command: { _tag: "GrantOwnGameSpace", copyId } },
        ]);
      }),
    ));

  it("a retired version waiting for space gets RemoveOwnGame from its writer", () =>
    run((fake, links) =>
      Effect.gen(function* () {
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectShared(fake, S1);
        yield* tick();
        const oldCopy = (yield* copyAt(v1.id, "shared")).id;
        yield* report(S1, {
          _tag: "OwnGameNeedsSpace",
          copyId: oldCopy,
          sizeBytes: 5000,
        });

        const v2 = yield* addVersion(appId, "2", 2);
        yield* tick(at(t0, 5));

        expect(commandsOf(fake, "RemoveOwnGame")).toEqual([
          {
            workerId: S1,
            command: {
              _tag: "RemoveOwnGame",
              copyId: oldCopy,
              slug: "soh",
              version: "1",
              target: "shared",
            },
          },
        ]);
        expect((yield* copyAt(v1.id, "shared")).state).toBe("removing");
        expect(
          commandsOf(fake, "PlaceOwnGame").map((p) => p.command.version),
        ).toEqual(["1", "2"]);

        // Прерванная раскладка уже не переводит копию обратно.
        yield* report(S1, { _tag: "OwnGamePlaced", copyId: oldCopy });
        expect((yield* copyAt(v1.id, "shared")).state).toBe("removing");

        yield* report(S1, { _tag: "OwnGameRemoved", copyId: oldCopy });
        yield* tick(at(t0, 10));

        expect((yield* copies()).map((c) => c.versionId)).toEqual([v2.id]);
        expect(links.deleted).toEqual([`object ${v1.objectKey}`]);
        const db = yield* Db;
        const versions = yield* db
          .select({ id: ownGameVersions.id })
          .from(ownGameVersions);
        expect(versions).toEqual([{ id: v2.id }]);
      }),
    ));

  it("an undelivered copy of a deleted game is just dropped", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        yield* saveCloudSettings({
          ...defaultCloudSettings,
          sharedLibrary: {
            ...defaultCloudSettings.sharedLibrary,
            enabled: true,
            nfsExport: "10.77.0.250:/srv/library",
          },
        });

        yield* tick();
        expect(
          (yield* copies()).map((c) => [c.place, c.state, c.writerId]),
        ).toEqual([["shared", "placing", null]]);

        yield* db
          .update(ownGames)
          .set({ deletingAt: t0, published: false })
          .where(eq(ownGames.appId, appId));
        yield* tick(at(t0, 5));

        expect(fake.sent).toEqual([]);
        expect(yield* copies()).toEqual([]);
      }),
    ));
});

describe("OwnGamePlacer: retiring versions and games", () => {
  it("removes the old version only where no session of the game holds a slot", () =>
    run((fake, links) =>
      Effect.gen(function* () {
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1, [{ slug: "soh", version: "1" }]);
        yield* connectPlace(fake, W2, [{ slug: "soh", version: "1" }]);
        yield* tick();
        yield* playingOn("s-play", appId, W1);

        const v2 = yield* addVersion(appId, "2", 2);
        yield* tick(at(t0, 5));

        expect(
          commandsOf(fake, "PlaceOwnGame").map((p) => [
            p.workerId,
            p.command.version,
          ]),
        ).toEqual([
          [W1, "2"],
          [W2, "2"],
        ]);
        expect(
          commandsOf(fake, "RemoveOwnGame").map((r) => [
            r.workerId,
            r.command.version,
            r.command.target,
          ]),
        ).toEqual([[W2, "1", "local"]]);
        expect((yield* copyAt(v1.id, W1)).state).toBe("ready");

        yield* tick(at(t0, 6));
        expect(commandsOf(fake, "RemoveOwnGame")).toHaveLength(1);

        yield* releaseSlot("s-play");
        yield* tick(at(t0, 10));
        const removes = commandsOf(fake, "RemoveOwnGame");
        expect(removes.map((r) => r.workerId)).toEqual([W2, W1]);

        yield* report(W1, {
          _tag: "OwnGameRemoveFailed",
          copyId: removes[1]!.command.copyId,
          reason: "Не удалось удалить пакет",
        });
        expect(yield* copyAt(v1.id, W1)).toMatchObject({
          state: "ready",
          error: "Не удалось удалить пакет",
        });
        yield* tick(at(t0, 11));
        expect(commandsOf(fake, "RemoveOwnGame")).toHaveLength(2);

        yield* reconnect(fake, W1);
        yield* tick(at(t0, 12));
        const retried = commandsOf(fake, "RemoveOwnGame");
        expect(retried.map((r) => r.workerId)).toEqual([W2, W1, W1]);

        yield* report(W2, {
          _tag: "OwnGameRemoved",
          copyId: retried[0]!.command.copyId,
        });
        yield* report(W1, {
          _tag: "OwnGameRemoved",
          copyId: retried[2]!.command.copyId,
        });
        yield* tick(at(t0, 15));

        expect((yield* copies()).map((c) => [c.place, c.versionId])).toEqual([
          [W1, v2.id],
          [W2, v2.id],
        ]);
        expect(links.deleted).toEqual([`object ${v1.objectKey}`]);
      }),
    ));

  it("deleting a game fails its queue, removes copies after sessions, then objects and rows", () =>
    run((fake, links) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        yield* seedUsers("u2", "u3");
        const v1 = yield* versionRow(appId, "1");
        yield* connectPlace(fake, W1, [{ slug: "soh", version: "1" }]);
        yield* connectPlace(fake, W2, [{ slug: "soh", version: "1" }]);
        yield* tick();
        yield* playingOn("s-play", appId, W1);
        yield* insertSession({
          id: "s-queued",
          userId: "u2",
          appId,
          state: "queued",
        });
        yield* insertSession({ id: "s-dota", userId: "u3", state: "queued" });
        // Загрузка новой версии ещё идёт, когда игру удаляют.
        const uploading = yield* addVersion(appId, "2", 2, "uploading");

        yield* db
          .update(ownGames)
          .set({ deletingAt: t0, published: false })
          .where(eq(ownGames.appId, appId));
        yield* tick(at(t0, 5));

        const queue = yield* db
          .select({
            id: sessions.id,
            state: sessions.state,
            failReason: sessions.failReason,
          })
          .from(sessions)
          .orderBy(asc(sessions.id));
        expect(queue).toEqual([
          { id: "s-dota", state: "queued", failReason: null },
          { id: "s-play", state: "playing", failReason: null },
          { id: "s-queued", state: "failed", failReason: ownGameDeletedReason },
        ]);
        expect(
          commandsOf(fake, "RemoveOwnGame").map((r) => r.workerId),
        ).toEqual([W2]);
        expect(commandsOf(fake, "PlaceOwnGame")).toEqual([]);
        expect(links.deleted).toEqual([`object ${uploading.objectKey}`]);

        yield* releaseSlot("s-play");
        yield* tick(at(t0, 10));
        const removes = commandsOf(fake, "RemoveOwnGame");
        expect(removes.map((r) => r.workerId)).toEqual([W2, W1]);
        expect(
          (yield* db.select({ appId: ownGames.appId }).from(ownGames)).length,
        ).toBe(1);

        for (const r of removes)
          yield* report(r.workerId, {
            _tag: "OwnGameRemoved",
            copyId: r.command.copyId,
          });
        yield* tick(at(t0, 15));

        expect(yield* copies()).toEqual([]);
        expect(links.deleted).toEqual([
          `object ${uploading.objectKey}`,
          `object ${v1.objectKey}`,
          `prefix images/${appId}/`,
          `prefix packages/${appId}/`,
        ]);
        expect(yield* db.select().from(ownGameVersions)).toEqual([]);
        expect(yield* db.select().from(ownGames)).toEqual([]);
        // Строка `games` остаётся ради истории сессий.
        expect(
          yield* db
            .select({ appId: games.appId })
            .from(games)
            .where(eq(games.appId, appId)),
        ).toEqual([{ appId }]);
      }),
    ));

  it("сбой удаления объекта одной игры не мешает очереди и уборке другой", () => {
    const record: PackageLinksRecord = { deleted: [] };
    const failing = new Set<string>();
    const flaky = Layer.effect(
      PackageLinks,
      Effect.gen(function* () {
        const base = yield* PackageLinks;
        return {
          ...base,
          deleteObject: (objectKey: string) =>
            failing.has(objectKey)
              ? Effect.die(new Error("S3 deleteObject: 503"))
              : base.deleteObject(objectKey),
        };
      }),
    ).pipe(Layer.provide(PackageLinks.test(record)));
    const logs = captureLogs();
    return run(
      () =>
        logs.provide(
          Effect.gen(function* () {
            const db = yield* Db;
            const a = yield* seed();
            const b = yield* seedOwnGame({ slug: "zelda", name: "Zelda" });
            yield* seedUsers("u2");
            const va = yield* versionRow(a, "1");
            const vb = yield* versionRow(b, "1");
            failing.add(va.objectKey);
            yield* insertSession({
              id: "s-queued",
              userId: "u2",
              appId: a,
              state: "queued",
            });
            yield* db
              .update(ownGames)
              .set({ deletingAt: t0, published: false });
            yield* tick();

            const [queued] = yield* db
              .select({ state: sessions.state })
              .from(sessions)
              .where(eq(sessions.id, "s-queued"));
            expect(queued?.state).toBe("failed");
            expect(record.deleted).toEqual([
              `object ${vb.objectKey}`,
              `prefix images/${b}/`,
              `prefix packages/${b}/`,
            ]);
            const rows = yield* db
              .select({ appId: ownGames.appId })
              .from(ownGames);
            expect(rows).toEqual([{ appId: a }]);
            expect(
              logs.lines.some(
                (l) =>
                  l.level === "Error" &&
                  l.text.includes("Own game version cleanup failed"),
              ),
            ).toBe(true);

            failing.clear();
            yield* tick(at(t0, 5));
            expect(yield* db.select().from(ownGames)).toEqual([]);
          }),
        ),
      flaky,
    );
  });

  it("удаление локального воркера убирает его копии, сборка версии идёт", () =>
    run((fake, links) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seed();
        const v1 = yield* versionRow(appId, "1");

        yield* connectPlace(fake, W1, [{ slug: "soh", version: "1" }]);
        yield* tick();
        expect((yield* copies()).map((c) => [c.place, c.state])).toEqual([
          [W1, "ready"],
        ]);

        const v2 = yield* addVersion(appId, "2", 2);
        yield* tick();
        expect(
          commandsOf(fake, "PlaceOwnGame").map((p) => p.command.version),
        ).toEqual(["2"]);

        yield* retireWorker(W1, new Date());

        yield* tick(at(t0, 5));

        expect(links.deleted).toEqual([`object ${v1.objectKey}`]);
        const versions = yield* db
          .select({ id: ownGameVersions.id })
          .from(ownGameVersions)
          .orderBy(ownGameVersions.version);
        expect(versions).toEqual([{ id: v2.id }]);
      }),
    ));
});

describe("OwnGamePlacer without OWN_GAMES_S3 keys", () => {
  it("warns once and places nothing", async () => {
    const fake = makeFakeHub();
    const warnings: Array<unknown> = [];
    const logger = Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") warnings.push(message);
    });
    const config = Layer.succeed(OrchestratorConfig, {
      ...testOrchestratorConfigValues,
      ownGamesS3: Option.none(),
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seed();
          yield* connectPlace(fake, W1);
          yield* tick();
          yield* tick(at(t0, 5));
          expect(fake.sent).toEqual([]);
          expect(yield* copies()).toEqual([]);
        }),
      ).pipe(
        Effect.provide(
          OwnGamePlacer.layerWithoutLoops.pipe(
            Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
            Layer.provide(PackageLinks.layer.pipe(Layer.provide(config))),
            Layer.provideMerge(DbTest),
          ),
        ),
        Effect.provide(Logger.layer([logger])),
        Effect.provideService(References.MinimumLogLevel, "Warn"),
      ),
    );
    expect(warnings).toHaveLength(1);
  });
});
