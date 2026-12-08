// EGS-данные для библиотеки игрока, страницы игры и запуска (план «Epic
// Games Store», задача 11): включён ли магазин и привязан ли аккаунт Epic,
// запрос синхронизации библиотеки по расписанию, EGS-строки библиотеки и
// причина недоступности игры для запуска/установки.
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

/** Библиотека Epic считается устаревшей и просится на синхронизацию после этого срока без обновления. */
export const EPIC_SYNC_AFTER = Duration.hours(6);

/** Привязанный аккаунт Epic — только то, что нужно библиотеке и `session.start`. */
export type EpicAccountSnapshot = {
  readonly state: EpicAccountState;
  readonly syncedAt: Date | null;
  readonly syncRequestedAt: Date | null;
};

/** Привязанный аккаунт Epic пользователя, `null` — не привязан. */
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

/** Включён ли магазин EGS и привязанный аккаунт Epic пользователя (для `libraryView`, экрана `/app`). */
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

/**
 * Запрашивает синхронизацию библиотеки Epic (ставит `syncRequestedAt = now`),
 * если магазин включён, аккаунт привязан и в порядке (`state = 'ok'`), запрос
 * ещё не стоит (`syncRequestedAt is null`) и библиотека давно не обновлялась
 * (`syncedAt` пусто или старше `EPIC_SYNC_AFTER`). Фоновый цикл оркестратора
 * (задача 9) сам снимет запрос, когда синхронизация пройдёт — здесь только
 * просим. Выключенный магазин, отсутствие аккаунта или `relink` — не просим:
 * синхронизация всё равно не выполнится.
 */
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

/** Строка EGS-игры в библиотеке пользователя (для `libraryView`). */
export type EgsLibraryRow = {
  readonly appId: number;
  readonly name: string;
  readonly playtimeMinutes: number;
  readonly coverUrl: string | null;
  readonly notRunnable: string | null;
};

/**
 * EGS-игры в библиотеке пользователя — присоединяет каталог `egs_games`
 * (обложка, причина недоступности); порядок — как у Steam-строк
 * (`LibraryRepo.listEntries`): по убыванию времени в игре, затем по имени.
 */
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
 * Обложки каталога Epic для `appIds` (для «Недавних»/«В тренде», где appId —
 * общий пул Steam/своих/EGS игр): карта `appId → coverUrl` только для тех из
 * `appIds`, что есть в `egs_games` (appId не из диапазона EGS в ответе не
 * будет — `RecentRepo`/`TrendingRepo` для них считают обложку иначе,
 * `LibraryService.coverUrl`). Нет строки каталога или обложка не задана —
 * в карте appId не будет вовсе: не угадываем Steam CDN для appId EGS (code
 * review I2 — гарантированный 404), вызывающий сам решает, чем заменить
 * (пустая строка).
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
      rows.flatMap((row) => (row.coverUrl === null ? [] : [[row.appId, row.coverUrl] as const])),
    );
  }).pipe(Effect.orDie);

/**
 * Почему игру EGS `appId` нельзя запустить/установить прямо сейчас (`null` —
 * можно): магазин выключен — `epicDisabledReason`; игру нельзя запускать в
 * GameCrate (сторонний лаунчер каталога Epic или блокировка админом,
 * `egsNotRunnable`) — её причина; у пользователя нет привязанного аккаунта
 * Epic или он требует переподключения (`state <> 'ok'`) — `epicRelinkReason`.
 * Владение игрой (строка `userGames`) здесь не проверяется — это прежняя
 * проверка `"NotOwned"` в `SessionRepo.startSession`, она идёт последней.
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
