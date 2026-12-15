// Пакеты игр «Из ящика» по местам: текущие версии и их копии. Читают api (админка)
// и оркестратор (раскладка, место в общей библиотеке).
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { Db } from "./Db";
import {
  ownGameCopies,
  ownGames,
  ownGameVersions,
  sessions,
  SHARED_PLACE,
} from "./schema";

type CopyState = (typeof ownGameCopies.$inferSelect)["state"];
type ArchiveFormat = (typeof ownGameVersions.$inferSelect)["format"];

export type CurrentOwnPackage = {
  readonly appId: number;
  readonly slug: string;
  readonly versionId: string;
  readonly version: string;
  readonly objectKey: string;
  readonly format: ArchiveFormat;
  readonly sizeBytes: number;
  readonly sha256: string | null;
  readonly command: string;
};

/** Текущие готовые пакеты игр, которые не удаляются: их должно быть по копии на каждом месте. */
export const currentOwnPackages = (): Effect.Effect<
  ReadonlyArray<CurrentOwnPackage>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        appId: ownGames.appId,
        slug: ownGames.slug,
        versionId: ownGameVersions.id,
        version: ownGameVersions.version,
        objectKey: ownGameVersions.objectKey,
        format: ownGameVersions.format,
        sizeBytes: ownGameVersions.sizeBytes,
        sha256: ownGameVersions.sha256,
        command: ownGameVersions.command,
      })
      .from(ownGames)
      .innerJoin(
        ownGameVersions,
        and(
          eq(ownGameVersions.appId, ownGames.appId),
          eq(ownGameVersions.version, ownGames.version),
        ),
      )
      .where(
        and(isNull(ownGames.deletingAt), eq(ownGameVersions.state, "ready")),
      )
      .orderBy(asc(ownGames.appId));
  }).pipe(Effect.orDie);

export type OwnCopyRow = {
  readonly id: string;
  readonly versionId: string;
  readonly appId: number;
  readonly slug: string;
  readonly version: string;
  readonly place: string;
  readonly state: CopyState;
  readonly error: string | null;
  readonly writerId: string | null;
  readonly spaceBytes: number | null;
  readonly spaceGrantedAt: Date | null;
};

/** Все копии всех версий, включая не текущие и копии удаляемых игр. */
export const ownCopies = (): Effect.Effect<
  ReadonlyArray<OwnCopyRow>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select({
        id: ownGameCopies.id,
        versionId: ownGameCopies.versionId,
        appId: ownGameVersions.appId,
        slug: ownGames.slug,
        version: ownGameVersions.version,
        place: ownGameCopies.place,
        state: ownGameCopies.state,
        error: ownGameCopies.error,
        writerId: ownGameCopies.writerId,
        spaceBytes: ownGameCopies.spaceBytes,
        spaceGrantedAt: ownGameCopies.spaceGrantedAt,
      })
      .from(ownGameCopies)
      .innerJoin(
        ownGameVersions,
        eq(ownGameVersions.id, ownGameCopies.versionId),
      )
      .innerJoin(ownGames, eq(ownGames.appId, ownGameVersions.appId))
      .orderBy(
        asc(ownGameVersions.appId),
        asc(ownGameVersions.seq),
        asc(ownGameCopies.place),
      );
  }).pipe(Effect.orDie);

/**
 * Переход в `placing` — новая попытка: прежний запрос места, разрешение и писатель
 * сбрасываются, иначе старое разрешение посчиталось бы местом новой раскладки.
 */
const copyFields = (state: CopyState, error: string | undefined) =>
  state === "placing"
    ? {
        state,
        error: error ?? null,
        writerId: null,
        spaceBytes: null,
        spaceRequestedAt: null,
        spaceGrantedAt: null,
      }
    : { state, error: error ?? null };

/** Копия версии на месте: создаёт или переводит существующую в `state`. Возвращает id копии. */
export const upsertCopy = (
  versionId: string,
  place: string,
  state: CopyState,
  error?: string,
): Effect.Effect<string, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const fields = copyFields(state, error);
    const [row] = yield* db
      .insert(ownGameCopies)
      .values({ versionId, place, ...fields })
      .onConflictDoUpdate({
        target: [ownGameCopies.versionId, ownGameCopies.place],
        set: { ...fields, updatedAt: new Date() },
      })
      .returning({ id: ownGameCopies.id });
    if (row === undefined) return yield* Effect.die("upsert без строки");
    return row.id;
  }).pipe(Effect.orDie);

/** `error` без значения стирает прошлую причину. */
export const setCopyState = (
  copyId: string,
  state: CopyState,
  error?: string,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(ownGameCopies)
      .set(copyFields(state, error))
      .where(eq(ownGameCopies.id, copyId));
  }).pipe(Effect.orDie);

/** Воркер, которому ушла команда раскладки или удаления копии; `null` — команды нет. */
export const setCopyWriter = (
  copyId: string,
  workerId: string | null,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(ownGameCopies)
      .set({ writerId: workerId })
      .where(eq(ownGameCopies.id, copyId));
  }).pipe(Effect.orDie);

export const deleteCopy = (copyId: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.delete(ownGameCopies).where(eq(ownGameCopies.id, copyId));
  }).pipe(Effect.orDie);

/**
 * Агент просит `bytes` под копию. Повтор запроса (переподключение) не сдвигает его в
 * общей очереди; после разрешения размер не меняется, как у установок. `true` — записан.
 */
export const requestCopySpace = (
  copyId: string,
  bytes: number,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(ownGameCopies)
      .set({
        spaceBytes: bytes,
        spaceRequestedAt: sql`coalesce(${ownGameCopies.spaceRequestedAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(
        and(
          eq(ownGameCopies.id, copyId),
          eq(ownGameCopies.state, "placing"),
          isNull(ownGameCopies.spaceGrantedAt),
        ),
      )
      .returning({ id: ownGameCopies.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

const sharedPlacing = and(
  eq(ownGameCopies.place, SHARED_PLACE),
  eq(ownGameCopies.state, "placing"),
);

/**
 * Разрешить раскладку копии общей библиотеки. С `writerId` — только если копию ведёт он:
 * сменившийся писатель спросит место сам. `true` — разрешение записано сейчас.
 */
export const grantCopySpace = (
  copyId: string,
  now: Date,
  writerId?: string,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(ownGameCopies)
      .set({ spaceGrantedAt: now })
      .where(
        and(
          eq(ownGameCopies.id, copyId),
          sharedPlacing,
          isNotNull(ownGameCopies.spaceBytes),
          isNull(ownGameCopies.spaceGrantedAt),
          writerId === undefined
            ? undefined
            : eq(ownGameCopies.writerId, writerId),
        ),
      )
      .returning({ id: ownGameCopies.id });
    return updated.length > 0;
  }).pipe(Effect.orDie);

export type PendingCopySpace = {
  readonly copyId: string;
  readonly workerId: string;
  readonly sizeBytes: number;
  readonly requestedAt: Date;
};

/**
 * Запросы места копий общей библиотеки без разрешения, старые первыми. Без писателя
 * разрешение отправить некому — такой запрос ждёт новой команды раскладки.
 */
export const pendingCopySpace = (): Effect.Effect<
  ReadonlyArray<PendingCopySpace>,
  never,
  Db
> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        copyId: ownGameCopies.id,
        workerId: ownGameCopies.writerId,
        sizeBytes: ownGameCopies.spaceBytes,
        requestedAt: ownGameCopies.spaceRequestedAt,
      })
      .from(ownGameCopies)
      .where(
        and(
          sharedPlacing,
          isNotNull(ownGameCopies.writerId),
          isNotNull(ownGameCopies.spaceRequestedAt),
          isNull(ownGameCopies.spaceGrantedAt),
        ),
      )
      .orderBy(asc(ownGameCopies.spaceRequestedAt), asc(ownGameCopies.id));
    return rows.flatMap(({ copyId, workerId, sizeBytes, requestedAt }) =>
      workerId === null || sizeBytes === null || requestedAt === null
        ? []
        : [{ copyId, workerId, sizeBytes, requestedAt }],
    );
  }).pipe(Effect.orDie);

/** Место, разрешённое копиям общей библиотеки, которые ещё раскладываются. */
export const grantedCopyBytes = (): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        bytes:
          sql<number>`coalesce(sum(${ownGameCopies.spaceBytes}), 0)`.mapWith(
            Number,
          ),
      })
      .from(ownGameCopies)
      .where(and(sharedPlacing, isNotNull(ownGameCopies.spaceGrantedAt)));
    return row?.bytes ?? 0;
  }).pipe(Effect.orDie);

/** Число копий общей библиотеки, которые раскладываются с разрешением: сверка их ещё не видит. */
export const grantedCopyCount = (): Effect.Effect<number, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(ownGameCopies)
      .where(and(sharedPlacing, isNotNull(ownGameCopies.spaceGrantedAt)));
    return row?.count ?? 0;
  }).pipe(Effect.orDie);

/**
 * Сессии игры, ждущие в очереди, — в `failed` с причиной `reason`: удаляемую игру очередь
 * больше не размещает, и без этого они ждали бы вечно. Слота и отрезков у них нет, поэтому
 * это тот же итог, что шаг автомата `Failed` из `queued`. Возвращает id сессий.
 */
export const failQueuedSessionsOfGame = (
  appId: number,
  reason: string,
  now: Date,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(sessions)
      .set({
        state: "failed",
        stateSince: now,
        endedAt: now,
        failReason: reason,
      })
      .where(and(eq(sessions.appId, appId), eq(sessions.state, "queued")))
      .returning({ id: sessions.id });
    return rows.map((row) => row.id);
  }).pipe(Effect.orDie);
