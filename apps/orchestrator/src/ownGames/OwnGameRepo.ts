// Запросы раскладки пакетов «Из ящика», которые нужны только оркестратору.
import {
  Db,
  holdsSlot,
  isActive,
  ownGameCopies,
  ownGames,
  ownGameVersions,
  sessions,
  workers,
} from "@cg/db";
import type { WorkerStats } from "@cg/rpc";
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";

type CopyState = (typeof ownGameCopies.$inferSelect)["state"];
type VersionState = (typeof ownGameVersions.$inferSelect)["state"];

export const placeWorkers = (): Effect.Effect<
  ReadonlyArray<{
    readonly id: string;
    readonly stats: WorkerStats | null;
    readonly draining: boolean;
  }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: workers.id,
        stats: workers.stats,
        draining: workers.draining,
      })
      .from(workers);
  }).pipe(Effect.orDie);

/** Новая копия, только если строки ещё нет: идущую раскладку повтор не сбрасывает. */
export const insertCopy = (
  versionId: string,
  place: string,
  state: CopyState,
): Effect.Effect<string | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .insert(ownGameCopies)
      .values({ versionId, place, state })
      .onConflictDoNothing()
      .returning({ id: ownGameCopies.id });
    return row?.id;
  }).pipe(Effect.orDie);

/**
 * Переход копии из одного из `from` в `to`; `writerId` — кто теперь ведёт копию (у готовой
 * и неудачной — никто). `false` — копия уже в другом состоянии или удалена.
 */
export const moveCopy = (
  copyId: string,
  from: ReadonlyArray<CopyState>,
  to: CopyState,
  writerId: string | null,
  error?: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(ownGameCopies)
      .set({ state: to, writerId, error: error ?? null })
      .where(
        and(eq(ownGameCopies.id, copyId), inArray(ownGameCopies.state, from)),
      )
      .returning({ id: ownGameCopies.id });
    return rows.length > 0;
  }).pipe(Effect.orDie);

/**
 * Команда копии ушла `writerId`. Запрос и разрешение места прежнего писателя к новому не
 * относятся: новый спросит сам.
 */
export const assignWriter = (
  copyId: string,
  writerId: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(ownGameCopies)
      .set({
        writerId,
        spaceBytes: null,
        spaceRequestedAt: null,
        spaceGrantedAt: null,
      })
      .where(
        and(
          eq(ownGameCopies.id, copyId),
          or(
            isNull(ownGameCopies.writerId),
            ne(ownGameCopies.writerId, writerId),
          ),
        ),
      );
  }).pipe(Effect.orDie);

/** Воркеры, на которых сессия игры держит слот: там версию игры не трогаем. */
export const slotHolders = (): Effect.Effect<
  ReadonlyArray<{ readonly workerId: string; readonly appId: number }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .selectDistinct({ workerId: sessions.workerId, appId: sessions.appId })
      .from(sessions)
      .where(and(holdsSlot, isNotNull(sessions.workerId)));
    return rows.flatMap(({ workerId, appId }) =>
      workerId === null ? [] : [{ workerId, appId }],
    );
  }).pipe(Effect.orDie);

export type OwnVersionRow = {
  readonly id: string;
  readonly appId: number;
  readonly version: string;
  readonly state: VersionState;
  readonly objectKey: string;
  readonly current: string | null;
  readonly deleting: boolean;
  readonly hasCopies: boolean;
};

export const ownVersions = (): Effect.Effect<
  ReadonlyArray<OwnVersionRow>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        id: ownGameVersions.id,
        appId: ownGameVersions.appId,
        version: ownGameVersions.version,
        state: ownGameVersions.state,
        objectKey: ownGameVersions.objectKey,
        current: ownGames.version,
        deletingAt: ownGames.deletingAt,
        hasCopies: sql<boolean>`${exists(
          db
            .select({ id: ownGameCopies.id })
            .from(ownGameCopies)
            .where(eq(ownGameCopies.versionId, ownGameVersions.id)),
        )}`.mapWith(Boolean),
      })
      .from(ownGameVersions)
      .innerJoin(ownGames, eq(ownGames.appId, ownGameVersions.appId));
    return rows.map(({ deletingAt, ...row }) => ({
      ...row,
      deleting: deletingAt !== null,
    }));
  }).pipe(Effect.orDie);

/** Строка версии без копий; `false` — копия появилась, версию не трогаем. */
export const deleteVersion = (
  versionId: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .delete(ownGameVersions)
      .where(
        and(
          eq(ownGameVersions.id, versionId),
          notExists(
            db
              .select({ id: ownGameCopies.id })
              .from(ownGameCopies)
              .where(eq(ownGameCopies.versionId, versionId)),
          ),
        ),
      )
      .returning({ id: ownGameVersions.id });
    return rows.length > 0;
  }).pipe(Effect.orDie);

/** Идёт или держит слот хоть одна сессия игры. */
export const gameBusy = (appId: number): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.appId, appId), or(isActive, holdsSlot)))
      .limit(1);
    return row !== undefined;
  }).pipe(Effect.orDie);

/** Строка удаляемой игры, у которой не осталось версий. Строка `games` остаётся. */
export const deleteOwnGameRow = (
  appId: number,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .delete(ownGames)
      .where(
        and(
          eq(ownGames.appId, appId),
          isNotNull(ownGames.deletingAt),
          notExists(
            db
              .select({ id: ownGameVersions.id })
              .from(ownGameVersions)
              .where(eq(ownGameVersions.appId, appId)),
          ),
        ),
      )
      .returning({ appId: ownGames.appId });
    return rows.length > 0;
  }).pipe(Effect.orDie);

export type CopyHead = {
  readonly id: string;
  readonly place: string;
  readonly state: CopyState;
  readonly writerId: string | null;
  readonly spaceGrantedAt: Date | null;
};

export const copyById = (
  copyId: string,
): Effect.Effect<CopyHead | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        id: ownGameCopies.id,
        place: ownGameCopies.place,
        state: ownGameCopies.state,
        writerId: ownGameCopies.writerId,
        spaceGrantedAt: ownGameCopies.spaceGrantedAt,
      })
      .from(ownGameCopies)
      .where(eq(ownGameCopies.id, copyId));
    return row;
  }).pipe(Effect.orDie);

/** Игры, которые админ удалил, а оркестратор ещё не убрал. */
export const deletingGames = (): Effect.Effect<
  ReadonlyArray<number>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({ appId: ownGames.appId })
      .from(ownGames)
      .where(isNotNull(ownGames.deletingAt));
    return rows.map((row) => row.appId);
  }).pipe(Effect.orDie);
