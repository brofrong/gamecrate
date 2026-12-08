// Блок «В тренде» на главной /app: сейчас играют и за неделю — по числу
// сессий (now) и разных пользователей (week) на игру.
import { Db, games, loadEgsSettings, sessions } from "@cg/db";
import { isEgsAppId, type TrendingEntry, type TrendingView } from "@cg/rpc";
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  ne,
  notInArray,
} from "drizzle-orm";
import { Effect } from "effect";
import * as CloudRepo from "./CloudRepo";
import * as EgsRepo from "./EgsRepo";
import * as LibraryRepo from "./LibraryRepo";
import { coverUrl } from "./LibraryService";
import * as OwnGamesRepo from "./OwnGamesRepo";

/** Не больше стольких игр в каждом из списков «сейчас»/«за неделю». */
const maxEntries = 12;

/** Окно «за неделю» — последние 7 суток от `now`. */
const weekMillis = 7 * 24 * 60 * 60 * 1000;

interface RankedGame {
  readonly appId: number;
  readonly name: string;
  readonly players: number;
}

const toEntries = (
  ranked: ReadonlyArray<RankedGame>,
  cloudStatuses: ReadonlyMap<number, TrendingEntry["cloud"]>,
  ownedAppIds: ReadonlySet<number>,
  egsCovers: ReadonlyMap<number, string>,
): ReadonlyArray<TrendingEntry> =>
  ranked.map((game) => ({
    appId: game.appId,
    name: game.name,
    // Обложка EGS — из каталога Epic (не Steam CDN, гарантированный 404 для
    // appId EGS: `coverUrl` в `LibraryService` рассчитан на Steam/свои игры,
    // см. I2 code review); нет обложки в каталоге — пустая строка.
    coverUrl: isEgsAppId(game.appId)
      ? egsCovers.get(game.appId) ?? ""
      : coverUrl(game.appId),
    cloud: CloudRepo.cloudStatusOf(cloudStatuses, game.appId),
    players: game.players,
    inLibrary: ownedAppIds.has(game.appId),
  }));

/**
 * «В тренде» для текущего пользователя: `now` — игры с сессиями в состояниях,
 * отличных от `ended`/`failed` (`players` — число таких сессий); `week` —
 * игры с сессиями за последние 7 суток от `now` в любом состоянии кроме
 * `failed` (`players` — число разных `user_id`). Оба списка — по убыванию
 * `players`, затем по имени, не больше 12; игра может быть в обоих.
 * Скрытые свои игры не попадают ни в один (`shownToPlayers`), открытые —
 * `inLibrary` у всех.
 */
export const trending = (
  userId: string,
  now: Date,
): Effect.Effect<TrendingView, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const weekAgo = new Date(now.getTime() - weekMillis);
    const egsSettings = yield* loadEgsSettings;

    const [nowRows, weekRows, ownedAppIds, published] = yield* Effect.all([
      db
        .select({
          appId: games.appId,
          name: games.name,
          players: count(sessions.id),
        })
        .from(sessions)
        .innerJoin(games, eq(sessions.appId, games.appId))
        .where(
          and(
            notInArray(sessions.state, ["ended", "failed"]),
            OwnGamesRepo.shownToPlayers(sessions.appId, egsSettings.enabled),
          ),
        )
        .groupBy(games.appId, games.name)
        .orderBy(desc(count(sessions.id)), asc(games.name))
        .limit(maxEntries),
      db
        .select({
          appId: games.appId,
          name: games.name,
          players: countDistinct(sessions.userId),
        })
        .from(sessions)
        .innerJoin(games, eq(sessions.appId, games.appId))
        .where(
          and(
            gte(sessions.createdAt, weekAgo),
            ne(sessions.state, "failed"),
            OwnGamesRepo.shownToPlayers(sessions.appId, egsSettings.enabled),
          ),
        )
        .groupBy(games.appId, games.name)
        .orderBy(desc(countDistinct(sessions.userId)), asc(games.name))
        .limit(maxEntries),
      LibraryRepo.ownedAppIds(userId),
      OwnGamesRepo.publishedOwnGames(),
    ]);

    const appIds = [
      ...new Set([...nowRows, ...weekRows].map((row) => row.appId)),
    ];
    const [cloudStatuses, egsCovers] = yield* Effect.all([
      CloudRepo.cloudStatuses(appIds),
      EgsRepo.coversOf(appIds.filter(isEgsAppId)),
    ]);
    // Открытые свои игры — в библиотеке у каждого (как в `libraryView`).
    const owned = new Set([
      ...ownedAppIds,
      ...published.map((game) => game.appId),
    ]);

    return {
      now: toEntries(nowRows, cloudStatuses, owned, egsCovers),
      week: toEntries(weekRows, cloudStatuses, owned, egsCovers),
    };
  }).pipe(Effect.orDie);
