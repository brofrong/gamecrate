// Синхронизация библиотеки Steam, обновление тиров ProtonDB и представление для `library.*`.
import type { Db } from "@cg/db";
import {
  type EpicLibraryState,
  isOwnAppId,
  type LibraryEntry,
  type LibraryView,
  ownGameAssetUrl,
  ProtonTier,
  type SteamUnavailable,
} from "@cg/rpc";
import { Cause, DateTime, Effect, Schema } from "effect";
import { ProtonDb } from "../steam/ProtonDb";
import { SteamApi } from "../steam/SteamApi";
import * as CloudRepo from "./CloudRepo";
import * as EgsRepo from "./EgsRepo";
import * as LibraryRepo from "./LibraryRepo";
import * as OwnGamesRepo from "./OwnGamesRepo";

/**
 * Вертикальная обложка 600×900: Steam (фолбэк на `header.jpg` — на фронте),
 * у своей игры — `cover.jpg` из её картинок на сайте.
 */
export const coverUrl = (appId: number) =>
  isOwnAppId(appId)
    ? ownGameAssetUrl(appId, "cover.jpg")
    : `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`;

/** Тир ProtonDB перепроверяется не чаще раза в сутки. */
const tierMaxAgeMillis = 24 * 60 * 60 * 1000;
/** Одновременных запросов к ProtonDB. */
const tierConcurrency = 4;

const isProtonTier = Schema.is(ProtonTier);

/**
 * Фоновую работу некому вернуть ошибку: логируем её (кроме прерывания при
 * остановке сервера) и завершаемся успешно. В сообщениях нет ключа Steam:
 * `SteamUnavailable` несёт только `reason`, ошибки БД — SQL и его параметры.
 */
const logFailure =
  (message: string) =>
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A | void, never, R> =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError(message, Cause.pretty(cause)),
      ),
    );

/**
 * Синхронизирует библиотеку со Steam. `Private` — профиль скрывает игры: ставится
 * `libraryPrivate`, сохранённая библиотека не меняется. `Synced` — библиотека
 * заменена списком из Steam. Ошибки БД — дефекты.
 */
export const syncLibrary = (
  userId: string,
  steamId: string,
): Effect.Effect<"Private" | "Synced", SteamUnavailable, Db | SteamApi> =>
  Effect.gen(function* () {
    const steam = yield* SteamApi;
    const owned = yield* steam.getOwnedGames(steamId);
    if (owned._tag === "Private") {
      yield* LibraryRepo.markPrivate(userId).pipe(Effect.orDie);
      return "Private" as const;
    }
    const now = yield* DateTime.nowAsDate;
    yield* LibraryRepo.replaceLibrary(userId, owned.games, now).pipe(
      Effect.orDie,
    );
    return "Synced" as const;
  }).pipe(Effect.withSpan("LibraryService.syncLibrary"));

/**
 * Обновляет тиры ProtonDB для игр, тир которых не проверялся или старше 24 ч.
 * До 4 запросов одновременно. Не падает: сбои логируются (сам ProtonDb уже
 * сводит 404/сеть/таймаут к `pending`).
 */
export const refreshTiers = (
  appIds: ReadonlyArray<number>,
): Effect.Effect<void, never, Db | ProtonDb> =>
  Effect.gen(function* () {
    const proton = yield* ProtonDb;
    const now = yield* DateTime.nowAsDate;
    const stale = yield* LibraryRepo.staleTierAppIds(
      appIds,
      new Date(now.getTime() - tierMaxAgeMillis),
    );
    yield* Effect.forEach(
      stale,
      (appId) =>
        Effect.gen(function* () {
          const tier = yield* proton.fetchTier(appId);
          const checkedAt = yield* DateTime.nowAsDate;
          yield* LibraryRepo.setTier(appId, tier, checkedAt);
        }).pipe(
          logFailure("ProtonDB tier update failed"),
          Effect.annotateLogs({ appId }),
        ),
      { concurrency: tierConcurrency, discard: true },
    );
  }).pipe(
    logFailure("ProtonDB tier refresh failed"),
    Effect.withSpan("LibraryService.refreshTiers"),
  );

/** `refreshTiers` для всех игр пользователя (запускается в фоне после синхронизации). */
export const refreshUserTiers = (
  userId: string,
): Effect.Effect<void, never, Db | ProtonDb> =>
  LibraryRepo.ownedAppIds(userId).pipe(
    Effect.flatMap(refreshTiers),
    logFailure("ProtonDB tier refresh failed"),
    Effect.annotateLogs({ userId }),
  );

/** Пора ли синхронизировать до ответа: у Steam-пользователя ещё не было синхронизации. */
export const needsInitialSync = (
  userId: string,
): Effect.Effect<boolean, never, Db> =>
  LibraryRepo.libraryState(userId).pipe(
    Effect.orDie,
    Effect.map(
      (state) => state !== undefined && state.librarySyncedAt === null,
    ),
  );

/**
 * Свои игры, открытые игрокам, — записи библиотеки любого пользователя (со
 * Steam и без, при закрытом профиле тоже): время в игре — по отрезкам наших
 * сессий, тир ProtonDB не проверяется (`pending`), облако — `Ready`.
 */
const ownEntries = (userId: string) =>
  Effect.gen(function* () {
    const rows = yield* OwnGamesRepo.publishedOwnGames();
    const appIds = rows.map((row) => row.appId);
    const playtime = yield* OwnGamesRepo.ownPlaytimeMinutes(userId, appIds);
    const cloud = yield* CloudRepo.cloudStatuses(appIds);
    const lastPlayed = yield* CloudRepo.lastPlayedAt(userId, appIds);
    return rows.map((row): LibraryEntry => ({
      appId: row.appId,
      name: row.name,
      playtimeMinutes: playtime.get(row.appId) ?? 0,
      protonTier: "pending",
      coverUrl: coverUrl(row.appId),
      cloud: CloudRepo.cloudStatusOf(cloud, row.appId),
      lastPlayedAt: lastPlayed.get(row.appId) ?? null,
    }));
  });

/**
 * Игры EGS в библиотеке пользователя (план «Epic Games Store»): обложка —
 * из каталога Epic (`egs_games.cover_url`), без обложки в каталоге — пустая
 * строка (не угадываем Steam CDN: для appId EGS это гарантированный 404,
 * `coverUrl(appId)` рассчитан на Steam/свои игры — см. I2 code review); тир
 * ProtonDB не проверяется (игры EGS не Steam-приложения, им всегда
 * `"pending"`); `notRunnable` — сторонний лаунчер каталога Epic или
 * блокировка админом (`EgsRepo.unavailableReason` для запуска считает то же
 * иначе — здесь только для подписи вместо кнопки).
 */
const egsLibraryEntries = (userId: string) =>
  Effect.gen(function* () {
    const rows = yield* EgsRepo.libraryEntries(userId);
    const appIds = rows.map((row) => row.appId);
    const cloud = yield* CloudRepo.cloudStatuses(appIds);
    const lastPlayed = yield* CloudRepo.lastPlayedAt(userId, appIds);
    return rows.map(
      (row): LibraryEntry => ({
        appId: row.appId,
        name: row.name,
        playtimeMinutes: row.playtimeMinutes,
        protonTier: "pending",
        coverUrl: row.coverUrl ?? "",
        cloud: CloudRepo.cloudStatusOf(cloud, row.appId),
        lastPlayedAt: lastPlayed.get(row.appId) ?? null,
        ...(row.notRunnable !== null ? { notRunnable: row.notRunnable } : {}),
      }),
    );
  });

/**
 * Библиотека пользователя из БД: Steam-игры, после них — открытые свои игры
 * (`ownEntries`) и игры EGS (план «Epic Games Store»). Закрытый профиль Steam
 * (`Private`) прячет только Steam-игры, свои и EGS остаются в `entries`.
 * Магазин EGS выключен — ни одной его строки и поля `epic` нет вовсе; включён
 * — `epic` есть только при привязанном аккаунте (`syncing` — запрос
 * синхронизации ещё не снят фоновым циклом).
 */
export const libraryView = (
  userId: string,
): Effect.Effect<LibraryView, never, Db> =>
  Effect.gen(function* () {
    const state = yield* LibraryRepo.libraryState(userId);
    const own = yield* ownEntries(userId);
    const egsState = yield* EgsRepo.libraryState(userId);
    const egs = egsState.enabled ? yield* egsLibraryEntries(userId) : [];
    const epic: EpicLibraryState | undefined =
      egsState.enabled && egsState.account !== null
        ? {
            state: egsState.account.state,
            syncing: egsState.account.syncRequestedAt !== null,
          }
        : undefined;
    if (state?.libraryPrivate)
      return {
        _tag: "Private",
        entries: [...own, ...egs],
        ...(epic !== undefined ? { epic } : {}),
      } as const;
    const rows = yield* LibraryRepo.listEntries(userId);
    const appIds = rows.map((row) => row.appId);
    const cloud = yield* CloudRepo.cloudStatuses(appIds);
    const lastPlayed = yield* CloudRepo.lastPlayedAt(userId, appIds);
    const steamProfile = yield* CloudRepo.hasSteamProfile(userId);
    const entries = rows.map((row): LibraryEntry => ({
      appId: row.appId,
      name: row.name,
      playtimeMinutes: row.playtimeMinutes,
      protonTier: isProtonTier(row.protonTier) ? row.protonTier : "pending",
      coverUrl: coverUrl(row.appId),
      cloud: CloudRepo.cloudStatusOf(cloud, row.appId),
      lastPlayedAt: lastPlayed.get(row.appId) ?? null,
    }));
    return {
      _tag: "Ready",
      entries: [...entries, ...own, ...egs],
      syncedAt: state?.librarySyncedAt?.toISOString() ?? null,
      steamProfile,
      ...(epic !== undefined ? { epic } : {}),
    } as const;
  }).pipe(Effect.orDie);

/**
 * Фоновая синхронизация при входе: для пользователя со `steamId` — `syncLibrary`,
 * затем `refreshUserTiers`. Не падает: недоступность Steam и прочие сбои логируются.
 */
export const syncOnLogin = (
  userId: string,
): Effect.Effect<void, never, Db | SteamApi | ProtonDb> =>
  Effect.gen(function* () {
    const state = yield* LibraryRepo.libraryState(userId).pipe(Effect.orDie);
    if (!state?.steamId) return;
    const result = yield* syncLibrary(userId, state.steamId);
    if (result === "Synced") yield* refreshUserTiers(userId);
  }).pipe(
    Effect.catchTag("SteamUnavailable", (error) =>
      Effect.logWarning("Steam library sync on login failed", {
        reason: error.reason,
      }),
    ),
    logFailure("Steam library sync on login failed"),
    Effect.annotateLogs({ userId }),
  );
