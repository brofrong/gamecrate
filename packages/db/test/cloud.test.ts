// Общие функции облачных серверов (`@cg/db/cloud`) и схема настроек облака (`@cg/rpc`).
import { CloudSettings, defaultCloudSettings } from "@cg/rpc";
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import {
  cloudServers,
  cloudWorkerIds,
  Db,
  enrollCloudWorker,
  gamestoreApps,
  games,
  installJobs,
  loadCloudSettings,
  loadCloudStatus,
  ownGameCopies,
  regions,
  retireWorker,
  saveCloudSettings,
  saveCloudStatus,
  sessions,
  settings,
  sha256Hex,
  user,
  workerBusy,
  workerClasses,
  workerCredentials,
  workers,
} from "../src/index";
import { ownGameVersions } from "../src/schema";
import { DbTest, seedOwnGame } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const insertUser = (db: Db["Service"], id: string) =>
  db.insert(user).values({
    id,
    name: "n",
    email: `${id}@steam.invalid`,
    emailVerified: false,
  });

const insertGame = (db: Db["Service"]) =>
  db.insert(games).values({ appId: 570, name: "Dota 2" });

const insertClassAndRegion = (db: Db["Service"]) =>
  Effect.gen(function* () {
    const [cls] = yield* db
      .insert(workerClasses)
      .values({ name: "Быстрое", rank: 2 })
      .returning({ id: workerClasses.id });
    const [region] = yield* db
      .insert(regions)
      .values({ code: "spb", name: "Питер" })
      .returning({ id: regions.id });
    return { classId: cls!.id, regionId: region!.id };
  });

describe("enrollCloudWorker", () => {
  it("creates worker with class, region and a code that hashes to credentials", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { classId, regionId } = yield* insertClassAndRegion(db);
        const before = Date.now();
        const codeTtlMs = 600_000;

        const code = yield* enrollCloudWorker("cloud-01", {
          classId,
          regionId,
          codeTtlMs,
        });
        const after = Date.now();

        const [worker] = yield* db
          .select()
          .from(workers)
          .where(eq(workers.id, "cloud-01"));
        const [creds] = yield* db
          .select()
          .from(workerCredentials)
          .where(eq(workerCredentials.workerId, "cloud-01"));

        expect(code).toHaveLength(24);
        expect(worker?.slots).toBe(0);
        expect(worker?.publicIp).toBe("");
        expect(worker?.classId).toBe(classId);
        expect(worker?.regionId).toBe(regionId);
        expect(creds?.enrollCodeHash).toBe(sha256Hex(code));
        expect(creds?.tokenHash).toBeNull();
        const expiresAt = creds!.enrollExpiresAt!.getTime();
        expect(expiresAt).toBeGreaterThanOrEqual(before + codeTtlMs - 1000);
        expect(expiresAt).toBeLessThanOrEqual(after + codeTtlMs + 1000);
      }),
    ));
});

describe("retireWorker", () => {
  it("revokes credentials, drains and clears library", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const { classId, regionId } = yield* insertClassAndRegion(db);
        yield* insertGame(db);
        yield* enrollCloudWorker("cloud-01", {
          classId,
          regionId,
          codeTtlMs: 600_000,
        });
        yield* db.insert(workers).values({
          id: "other-worker",
          publicIp: "203.0.113.1",
          slots: 1,
        });
        yield* db
          .update(workerCredentials)
          .set({ tokenHash: sha256Hex("cgw_token") })
          .where(eq(workerCredentials.workerId, "cloud-01"));
        yield* db.insert(gamestoreApps).values([
          { workerId: "cloud-01", appId: 570, sizeBytes: 1, buildId: "1" },
          { workerId: "other-worker", appId: 570, sizeBytes: 1, buildId: "1" },
        ]);

        const now = new Date();
        yield* retireWorker("cloud-01", now);

        const [creds] = yield* db
          .select()
          .from(workerCredentials)
          .where(eq(workerCredentials.workerId, "cloud-01"));
        const [worker] = yield* db
          .select()
          .from(workers)
          .where(eq(workers.id, "cloud-01"));
        const own = yield* db
          .select()
          .from(gamestoreApps)
          .where(eq(gamestoreApps.workerId, "cloud-01"));
        const other = yield* db
          .select()
          .from(gamestoreApps)
          .where(eq(gamestoreApps.workerId, "other-worker"));

        expect(creds?.tokenHash).toBeNull();
        expect(creds?.revokedAt?.getTime()).toBe(now.getTime());
        expect(worker?.draining).toBe(true);
        expect(own).toHaveLength(0);
        expect(other).toHaveLength(1);
      }),
    ));

  it("удаляет копии игр удаляемого воркера, но не shared", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* seedOwnGame({ slug: "soh", name: "SoH" });
        yield* db.insert(workers).values([
          { id: "w-local", publicIp: "", slots: 1 },
          { id: "w-other", publicIp: "", slots: 1 },
        ]);

        const [ver] = yield* db
          .select({ id: ownGameVersions.id })
          .from(ownGameVersions);
        const versionId = ver?.id;
        expect(versionId).toBeDefined();

        yield* db.insert(ownGameCopies).values([
          { versionId: versionId!, place: "w-local", state: "ready" },
          { versionId: versionId!, place: "w-other", state: "ready" },
          { versionId: versionId!, place: "shared", state: "ready" },
        ]);

        const now = new Date();
        yield* retireWorker("w-local", now);

        const copies = yield* db
          .select({ place: ownGameCopies.place })
          .from(ownGameCopies)
          .orderBy(ownGameCopies.place);
        expect(copies.map((c) => c.place)).toEqual(["shared", "w-other"]);
      }),
    ));
});

describe("cloudWorkerIds", () => {
  it("only live cloud servers' workerId are returned", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(workers).values([
          { id: "w-ready", publicIp: "", slots: 0 },
          { id: "w-deleting", publicIp: "", slots: 0 },
        ]);
        yield* db.insert(cloudServers).values([
          {
            name: "cg-1",
            workerId: "w-ready",
            state: "ready",
            imageId: "img",
            flavorId: "3101",
          },
          {
            name: "cg-2",
            workerId: "w-deleting",
            state: "deleting",
            imageId: "img",
            flavorId: "3101",
          },
          {
            name: "cg-3",
            workerId: null,
            state: "requested",
            imageId: "img",
            flavorId: "3101",
          },
        ]);

        const ids = yield* cloudWorkerIds();
        expect(ids).toEqual(new Set(["w-ready"]));
      }),
    ));
});

describe("workerBusy", () => {
  it("is true for slot holder or running install, false otherwise", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u1");
        yield* insertGame(db);
        yield* db.insert(workers).values([
          { id: "w-slot", publicIp: "203.0.113.1", slots: 1 },
          { id: "w-install", publicIp: "203.0.113.2", slots: 1 },
          { id: "w-idle", publicIp: "203.0.113.3", slots: 1 },
          { id: "w-released", publicIp: "203.0.113.4", slots: 1 },
        ]);
        yield* db.insert(sessions).values({
          id: crypto.randomUUID(),
          userId: "u1",
          appId: 570,
          workerId: "w-slot",
          slot: 0,
        });
        yield* db.insert(sessions).values({
          id: crypto.randomUUID(),
          userId: "u1",
          appId: 570,
          state: "ended",
          workerId: "w-released",
          slot: 0,
          slotReleasedAt: new Date(),
        });
        yield* db.insert(installJobs).values({
          id: crypto.randomUUID(),
          appId: 570,
          userId: "u1",
          workerId: "w-install",
          state: "running",
        });

        expect(yield* workerBusy("w-slot")).toBe(true);
        expect(yield* workerBusy("w-install")).toBe(true);
        expect(yield* workerBusy("w-idle")).toBe(false);
        expect(yield* workerBusy("w-released")).toBe(false);
      }),
    ));

  it("is true for an active reservation, false once the session ended", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* insertUser(db, "u1");
        yield* insertUser(db, "u2");
        yield* insertGame(db);
        yield* db.insert(workers).values([
          { id: "w-reserved", publicIp: "203.0.113.1", slots: 1 },
          { id: "w-stale", publicIp: "203.0.113.2", slots: 1 },
        ]);
        // Резерв места под установку: держит сервер, пока сессия в очереди
        // или в установке, и гаснет сам, когда она кончилась.
        yield* db.insert(sessions).values({
          id: crypto.randomUUID(),
          userId: "u1",
          appId: 570,
          state: "installing",
          reservedWorkerId: "w-reserved",
          reservedSlot: 0,
        });
        yield* db.insert(sessions).values({
          id: crypto.randomUUID(),
          userId: "u2",
          appId: 570,
          state: "ended",
          reservedWorkerId: "w-stale",
          reservedSlot: 0,
        });

        expect(yield* workerBusy("w-reserved")).toBe(true);
        expect(yield* workerBusy("w-stale")).toBe(false);
      }),
    ));
});

describe("cloud settings", () => {
  it("missing row loads defaults", () =>
    run(
      Effect.gen(function* () {
        const loaded = yield* loadCloudSettings;
        expect(loaded).toEqual(defaultCloudSettings);
      }),
    ));

  it("partial row keeps saved fields and fills the rest with defaults", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.insert(settings).values({
          key: "cloud",
          value: { enabled: true, maxServers: 5 },
        });
        const loaded = yield* loadCloudSettings;
        expect(loaded).toEqual({
          ...defaultCloudSettings,
          enabled: true,
          maxServers: 5,
        });
      }),
    ));

  it("round-trips through saveCloudSettings/loadCloudSettings", () =>
    run(
      Effect.gen(function* () {
        const value: CloudSettings = {
          ...defaultCloudSettings,
          enabled: true,
          minServers: 1,
          maxServers: 3,
        };
        yield* saveCloudSettings(value);
        const loaded = yield* loadCloudSettings;
        expect(loaded).toEqual(value);
      }),
    ));

  it("minServers > maxServers is rejected by the schema", () => {
    expect(() =>
      Schema.decodeUnknownSync(CloudSettings)({
        ...defaultCloudSettings,
        minServers: 2,
        maxServers: 1,
      }),
    ).toThrow();
  });

  it("start > end окна удаления отклоняется схемой", () => {
    expect(() =>
      Schema.decodeUnknownSync(CloudSettings)({
        ...defaultCloudSettings,
        deleteWindowStartMinute: 10,
        deleteWindowEndMinute: 5,
      }),
    ).toThrow();
  });
});

describe("cloud status", () => {
  it("record of the previous version without createFailures decodes it as 0", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        expect((yield* loadCloudStatus).createFailures).toBe(0);
        yield* db.insert(settings).values({
          key: "cloudStatus",
          value: {
            checkedAt: "2026-12-01T10:00:00.000Z",
            error: "квота",
            pausedUntil: "2026-12-01T10:01:00.000Z",
            tokenExpiresAt: null,
            floatingIpQuota: 12,
            infra: null,
          },
        });
        const loaded = yield* loadCloudStatus;
        expect(loaded.error).toBe("квота");
        expect(loaded.createFailures).toBe(0);
        expect(loaded.errorKind).toBeNull();
        yield* saveCloudStatus({
          ...loaded,
          createFailures: 3,
          errorKind: "quota",
        });
        const saved = yield* loadCloudStatus;
        expect(saved.createFailures).toBe(3);
        expect(saved.errorKind).toBe("quota");
      }),
    ));
});
