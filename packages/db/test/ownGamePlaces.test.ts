// Версии и копии пакетов игр «Из ящика»: текущие пакеты, копии по местам, место в общей библиотеке.
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import {
  currentOwnPackages,
  Db,
  deleteCopy,
  failQueuedSessionsOfGame,
  grantCopySpace,
  grantedCopyBytes,
  grantedCopyCount,
  ownCopies,
  ownGames,
  ownGameVersions,
  pendingCopySpace,
  requestCopySpace,
  sessions,
  SHARED_PLACE,
  setCopyState,
  setCopyWriter,
  upsertCopy,
  user,
} from "../src/index";
import { DbTest, seedOwnGame } from "./testDb";

const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(Effect.scoped(eff.pipe(Effect.provide(DbTest))));

const now = new Date("2026-12-14T12:00:00Z");

const currentVersionId = (appId: number) =>
  Effect.gen(function* () {
    const pkg = (yield* currentOwnPackages()).find((p) => p.appId === appId);
    if (pkg === undefined) return yield* Effect.die("нет текущего пакета");
    return pkg.versionId;
  });

describe("currentOwnPackages", () => {
  it("returns the ready current version of each game", () =>
    run(
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({
          slug: "soh",
          name: "SoH",
          version: "9.3.1-1",
        });

        const packages = yield* currentOwnPackages();

        expect(packages).toHaveLength(1);
        expect(packages[0]).toMatchObject({
          appId,
          slug: "soh",
          version: "9.3.1-1",
          format: "tar.gz",
          command: "",
        });
        expect(packages[0]?.objectKey).toBe(
          `packages/${appId}/${packages[0]?.versionId}.tar.gz`,
        );
        expect(packages[0]?.sizeBytes).toBeGreaterThan(0);
      }),
    ));

  it("skips a game without a ready version and a game being deleted", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const kept = yield* seedOwnGame({ slug: "kept", name: "Kept" });
        const deleting = yield* seedOwnGame({ slug: "gone", name: "Gone" });
        yield* db
          .update(ownGames)
          .set({ deletingAt: now })
          .where(eq(ownGames.appId, deleting));

        // Новая игра: версия ещё грузится, текущей нет.
        const uploading = yield* seedOwnGame({ slug: "new", name: "New" });
        yield* db
          .update(ownGameVersions)
          .set({ state: "uploading" })
          .where(eq(ownGameVersions.appId, uploading));
        yield* db
          .update(ownGames)
          .set({ version: null })
          .where(eq(ownGames.appId, uploading));

        // Текущая версия указывает на сбойную загрузку.
        const failed = yield* seedOwnGame({ slug: "bad", name: "Bad" });
        yield* db
          .update(ownGameVersions)
          .set({ state: "failed" })
          .where(eq(ownGameVersions.appId, failed));

        const appIds = (yield* currentOwnPackages()).map((p) => p.appId);
        expect(appIds).toEqual([kept]);
      }),
    ));
});

describe("own game copies", () => {
  it("upsertCopy twice for the same place keeps one row", () =>
    run(
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* currentVersionId(appId);

        const first = yield* upsertCopy(versionId, "w1", "placing");
        const second = yield* upsertCopy(versionId, "w1", "failed", "нет run");
        yield* upsertCopy(versionId, SHARED_PLACE, "placing");

        expect(second).toBe(first);
        const copies = yield* ownCopies();
        expect(copies).toHaveLength(2);
        expect(copies.find((c) => c.place === "w1")).toMatchObject({
          id: first,
          versionId,
          appId,
          slug: "soh",
          version: "1",
          state: "failed",
          error: "нет run",
          spaceBytes: null,
          spaceGrantedAt: null,
          writerId: null,
        });
      }),
    ));

  it("deleting a version removes its copies", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* currentVersionId(appId);
        yield* upsertCopy(versionId, "w1", "ready");
        yield* upsertCopy(versionId, SHARED_PLACE, "ready");

        yield* db
          .delete(ownGameVersions)
          .where(eq(ownGameVersions.id, versionId));

        expect(yield* ownCopies()).toEqual([]);
      }),
    ));

  it("setCopyState and deleteCopy change one copy", () =>
    run(
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* currentVersionId(appId);
        const id = yield* upsertCopy(versionId, "w1", "placing");
        const other = yield* upsertCopy(versionId, "w2", "placing");

        yield* setCopyState(id, "failed", "нет файла запуска");
        expect((yield* ownCopies()).find((c) => c.id === id)).toMatchObject({
          state: "failed",
          error: "нет файла запуска",
        });

        yield* setCopyState(id, "ready");
        expect((yield* ownCopies()).find((c) => c.id === id)).toMatchObject({
          state: "ready",
          error: null,
        });

        yield* deleteCopy(id);
        expect((yield* ownCopies()).map((c) => c.id)).toEqual([other]);
      }),
    ));

  it("shared space: request, grant and retry", () =>
    run(
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* currentVersionId(appId);
        const id = yield* upsertCopy(versionId, SHARED_PLACE, "placing");
        const later = new Date(now.getTime() + 60_000);

        // Без писателя запрос ждать некому отвечать — его нет в очереди.
        yield* requestCopySpace(id, 5000, now);
        expect(yield* pendingCopySpace()).toEqual([]);

        yield* setCopyWriter(id, "w1");
        // Повторный запрос после переподключения не сдвигает место в очереди.
        yield* requestCopySpace(id, 5000, later);
        expect(yield* pendingCopySpace()).toEqual([
          { copyId: id, workerId: "w1", sizeBytes: 5000, requestedAt: now },
        ]);
        expect(yield* grantedCopyBytes()).toBe(0);

        expect(yield* grantCopySpace(id, later)).toBe(true);
        expect(yield* grantCopySpace(id, later)).toBe(false);
        expect(yield* pendingCopySpace()).toEqual([]);
        expect(yield* grantedCopyBytes()).toBe(5000);
        expect((yield* ownCopies())[0]).toMatchObject({
          spaceBytes: 5000,
          spaceGrantedAt: later,
          writerId: "w1",
        });

        // Готовая копия место больше не держит в полёте.
        yield* setCopyState(id, "ready");
        expect(yield* grantedCopyBytes()).toBe(0);

        // «Повторить» — новая попытка: старый запрос и писатель не в счёт.
        yield* setCopyState(id, "failed", "сбой");
        yield* setCopyState(id, "placing");
        expect((yield* ownCopies())[0]).toMatchObject({
          state: "placing",
          error: null,
          spaceGrantedAt: null,
          writerId: null,
        });
        expect(yield* grantedCopyBytes()).toBe(0);
      }),
    ));

  it("local copies do not count towards shared space", () =>
    run(
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* currentVersionId(appId);
        const id = yield* upsertCopy(versionId, "w1", "placing");
        yield* setCopyWriter(id, "w1");
        yield* requestCopySpace(id, 5000, now);

        expect(yield* pendingCopySpace()).toEqual([]);
        yield* grantCopySpace(id, now);
        expect(yield* grantedCopyBytes()).toBe(0);
      }),
    ));
});

describe("разрешение места копии", () => {
  it("с писателем разрешение записывается только тому, кто ведёт копию", () =>
    run(
      Effect.gen(function* () {
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const versionId = yield* currentVersionId(appId);
        const id = yield* upsertCopy(versionId, SHARED_PLACE, "placing");
        yield* setCopyWriter(id, "w2");
        yield* requestCopySpace(id, 5000, now);
        expect(yield* grantedCopyCount()).toBe(0);

        expect(yield* grantCopySpace(id, now, "w1")).toBe(false);
        expect(yield* grantedCopyCount()).toBe(0);
        expect(yield* grantCopySpace(id, now, "w2")).toBe(true);
        expect(yield* grantedCopyCount()).toBe(1);

        yield* setCopyState(id, "ready");
        expect(yield* grantedCopyCount()).toBe(0);
      }),
    ));
});

describe("failQueuedSessionsOfGame", () => {
  it("fails only queued sessions of that game", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const appId = yield* seedOwnGame({ slug: "soh", name: "SoH" });
        const other = yield* seedOwnGame({ slug: "other", name: "Other" });
        // У игрока одна живая сессия: каждой — свой игрок.
        yield* db.insert(user).values(
          ["u1", "u2", "u3"].map((id) => ({
            id,
            name: id,
            email: `${id}@steam.invalid`,
            emailVerified: false,
          })),
        );
        yield* db.insert(sessions).values([
          { id: "queued", userId: "u1", appId, state: "queued" },
          { id: "playing", userId: "u2", appId, state: "playing" },
          { id: "other", userId: "u3", appId: other, state: "queued" },
        ]);

        const failed = yield* failQueuedSessionsOfGame(
          appId,
          "Игра удалена",
          now,
        );

        expect(failed).toEqual(["queued"]);
        const rows = yield* db
          .select({
            id: sessions.id,
            state: sessions.state,
            failReason: sessions.failReason,
            endedAt: sessions.endedAt,
          })
          .from(sessions)
          .orderBy(sessions.id);
        expect(rows).toEqual([
          { id: "other", state: "queued", failReason: null, endedAt: null },
          { id: "playing", state: "playing", failReason: null, endedAt: null },
          {
            id: "queued",
            state: "failed",
            failReason: "Игра удалена",
            endedAt: now,
          },
        ]);
      }).pipe(Effect.orDie),
    ));
});
