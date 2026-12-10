// Api библиотеку Epic не синхронизирует: только ставит `syncRequestedAt`,
// а синхронизацию выполняет и снимает запрос фоновый цикл оркестратора.
import {
  Db,
  egsGameOf,
  egsGames,
  egsNotRunnable,
  epicAccounts,
  games,
  loadEgsSettings,
  userGames,
} from "@cg/db";
import {
  type EpicAccountState,
  epicDisabledReason,
  epicRelinkReason,
} from "@cg/rpc";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { Duration, Effect } from "effect";

export const EPIC_SYNC_AFTER = Duration.hours(6);

export type EpicAccountSnapshot = {
  readonly state: EpicAccountState;
  readonly syncedAt: Date | null;
  readonly syncRequestedAt: Date | null;
};

/** `null` — не привязан. */
const accountOf = (
  userId: string,
): Effect.Effect<EpicAccountSnapshot | null, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        state: epicAccounts.state,
        syncedAt: epicAccounts.syncedAt,
        syncRequestedAt: epicAccounts.syncRequestedAt,
      })
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    return row ?? null;
  }).pipe(Effect.orDie);

export const libraryState = (
  userId: string,
): Effect.Effect<
  { readonly enabled: boolean; readonly account: EpicAccountSnapshot | null },
  never,
  Db
> =>
  Effect.gen(function* () {
    const settings = yield* loadEgsSettings;
    const account = yield* accountOf(userId);
    return { enabled: settings.enabled, account };
  });

/** При выключенном магазине или `state <> 'ok'` не просим: синхронизация всё равно не пройдёт. */
export const requestSyncIfStale = (
  userId: string,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const settings = yield* loadEgsSettings;
    if (!settings.enabled) return;
    const account = yield* accountOf(userId);
    if (account === null || account.state !== "ok") return;
    if (account.syncRequestedAt !== null) return;
    const stale =
      account.syncedAt === null ||
      now.getTime() - account.syncedAt.getTime() >
        Duration.toMillis(EPIC_SYNC_AFTER);
    if (!stale) return;
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set({ syncRequestedAt: now })
      .where(eq(epicAccounts.userId, userId))
      .pipe(Effect.orDie);
  });

export type EgsLibraryRow = {
  readonly appId: number;
  readonly name: string;
  readonly playtimeMinutes: number;
  readonly coverUrl: string | null;
  readonly notRunnable: string | null;
};

/** Порядок как у Steam-строк в `LibraryRepo.listEntries`. */
export const libraryEntries = (
  userId: string,
): Effect.Effect<ReadonlyArray<EgsLibraryRow>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        appId: userGames.appId,
        name: games.name,
        playtimeMinutes: userGames.playtimeMinutes,
        coverUrl: egsGames.coverUrl,
        blockedReason: egsGames.blockedReason,
        thirdParty: egsGames.thirdParty,
      })
      .from(userGames)
      .innerJoin(games, eq(games.appId, userGames.appId))
      .innerJoin(egsGames, eq(egsGames.appId, userGames.appId))
      .where(eq(userGames.userId, userId))
      .orderBy(desc(userGames.playtimeMinutes), asc(games.name));
    return rows.map((row) => ({
      appId: row.appId,
      name: row.name,
      playtimeMinutes: row.playtimeMinutes,
      coverUrl: row.coverUrl,
      notRunnable: egsNotRunnable(row),
    }));
  }).pipe(Effect.orDie);

/**
 * Нет обложки в каталоге — appId в карте нет вовсе. Steam CDN для appId EGS
 * не подставлять: там гарантированный 404, вызывающий ставит пустую строку.
 */
export const coversOf = (
  appIds: ReadonlyArray<number>,
): Effect.Effect<ReadonlyMap<number, string>, never, Db> =>
  Effect.gen(function* () {
    if (appIds.length === 0) return new Map();
    const db = yield* Db;
    const rows = yield* db
      .select({ appId: egsGames.appId, coverUrl: egsGames.coverUrl })
      .from(egsGames)
      .where(inArray(egsGames.appId, [...appIds]));
    return new Map(
      rows.flatMap((row) =>
        row.coverUrl === null ? [] : [[row.appId, row.coverUrl] as const],
      ),
    );
  }).pipe(Effect.orDie);

/**
 * `null` — можно запускать. Владение игрой здесь не проверяется: это делает
 * `SessionCommands.startSession` (`NotOwned`) уже после этой проверки.
 */
export const unavailableReason = (
  appId: number,
  userId: string,
): Effect.Effect<string | null, never, Db> =>
  Effect.gen(function* () {
    const settings = yield* loadEgsSettings;
    if (!settings.enabled) return epicDisabledReason;
    const row = yield* egsGameOf(appId);
    const notRunnable = row === undefined ? null : egsNotRunnable(row);
    if (notRunnable !== null) return notRunnable;
    const account = yield* accountOf(userId);
    if (account === null || account.state !== "ok") return epicRelinkReason;
    return null;
  });
