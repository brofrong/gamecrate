// Факты из Steam, которых нет в нашей базе: чем игра была до запуска и какие достижения открыты у нас.
import { Db, playSegments, steamLibraries, user, userGames } from "@cg/db";
import { isEgsAppId, isOwnAppId } from "@cg/rpc";
import { and, eq, gt, max, ne } from "drizzle-orm";
import { Effect } from "effect";
import { resolveDetails } from "../library/GameService";
import { SteamApi } from "../steam/SteamApi";
import { SteamOpenData } from "../steam/SteamOpenData";
import type { SteamStoreApi } from "../steam/SteamStoreApi";
import * as AchievementRepo from "./AchievementRepo";
import type { DueSession } from "./AchievementRepo";
import { DAY, HOUR, MINUTE } from "./localTime";

const LIBRARY_MAX_AGE = HOUR;

/** Позже Steam уже досчитал в библиотеку эту сессию, и «до запуска» не восстановить. */
const BASELINE_WINDOW = 5 * MINUTE;

const DORMANT_MS = 182 * DAY;

/** Часы Steam и отрезки игры расходятся на минуту-другую. */
const UNLOCK_SLACK = 2 * MINUTE;

const POLL_EVERY = 10 * MINUTE;

/** Steam публикует последние достижения не сразу после выхода из игры. */
const LAST_POLL_AFTER = 5 * MINUTE;

/** Процент игроков, открывших достижение: меньше — редкое. */
const RARE_PERCENT = 1;

const isSteamApp = (appId: number) => !isOwnAppId(appId) && !isEgsAppId(appId);

const ownLastPlayed = (session: DueSession) =>
  Db.use((db) =>
    db
      .select({ at: max(playSegments.endedAt) })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.userId, session.userId),
          eq(playSegments.appId, session.appId),
          eq(playSegments.billable, true),
          ne(playSegments.sessionId, session.sessionId),
        ),
      ),
  ).pipe(
    Effect.map(([row]) => row?.at ?? null),
    Effect.orDie,
  );

const loadLibrary = (session: DueSession, steamId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [[game], [client]] = yield* Effect.all([
      db
        .select({
          minutes: userGames.playtimeMinutes,
          lastPlayedAt: userGames.steamLastPlayedAt,
        })
        .from(userGames)
        .where(
          and(
            eq(userGames.userId, session.userId),
            eq(userGames.appId, session.appId),
          ),
        ),
      db
        .select({ lastPlayed: steamLibraries.lastPlayed })
        .from(steamLibraries)
        .where(
          and(
            eq(steamLibraries.userId, session.userId),
            eq(steamLibraries.steamId, steamId),
          ),
        ),
    ]);
    const seconds = client?.lastPlayed[String(session.appId)];
    return {
      game,
      clientLastPlayedAt:
        seconds === undefined ? null : new Date(seconds * 1000),
    };
  }).pipe(Effect.orDie);

const mark = (
  session: DueSession,
  kind: "untouched" | "dormant",
  at: Date,
): AchievementRepo.Fact => ({
  userId: session.userId,
  kind,
  item: String(session.appId),
  at,
});

const isDormant = (session: DueSession, dates: ReadonlyArray<Date | null>) => {
  const before = dates.flatMap((date) =>
    date !== null && date < session.createdAt ? [date.getTime()] : [],
  );
  return (
    before.length > 0 &&
    session.createdAt.getTime() - Math.max(...before) > DORMANT_MS
  );
};

/**
 * Чем была игра до этого запуска: «ни минуты» и «полгода не открывал». `false` — Steam не ответил,
 * спросить ещё раз.
 */
export const baseline = (
  session: DueSession,
  now: Date,
): Effect.Effect<boolean, never, Db | SteamApi> =>
  Effect.gen(function* () {
    const { userId, steamId, createdAt } = session;
    const ours = yield* ownLastPlayed(session);
    if (!isSteamApp(session.appId)) {
      if (isDormant(session, [ours]))
        yield* AchievementRepo.addFacts([mark(session, "dormant", createdAt)]);
      return true;
    }
    const elapsed = now.getTime() - createdAt.getTime();
    if (steamId === null || elapsed > BASELINE_WINDOW) return true;

    const db = yield* Db;
    const [account] = yield* db
      .select({ syncedAt: user.librarySyncedAt })
      .from(user)
      .where(eq(user.id, userId))
      .pipe(Effect.orDie);
    const syncedAt = account?.syncedAt ?? null;
    const saved = yield* loadLibrary(session, steamId);
    let game = saved.game;
    // Ответ не сохраняем: закрытый на время профиль убрал бы игры Steam из «Моих игр».
    if (
      syncedAt === null ||
      now.getTime() - syncedAt.getTime() > LIBRARY_MAX_AGE
    ) {
      const owned = yield* (yield* SteamApi)
        .getOwnedGames(steamId)
        .pipe(Effect.catch(() => Effect.succeed("Unavailable" as const)));
      if (owned === "Unavailable") return false;
      if (owned._tag === "Private") return true;
      const fresh = owned.games.find(({ appId }) => appId === session.appId);
      game = fresh && {
        minutes: fresh.playtimeMinutes,
        lastPlayedAt: fresh.lastPlayedAt ?? null,
      };
    }

    if (game === undefined) return true;
    const counted =
      game.lastPlayedAt !== null && game.lastPlayedAt >= createdAt;
    const minutes = counted
      ? game.minutes - Math.ceil(elapsed / MINUTE)
      : game.minutes;
    const steamDates = [game.lastPlayedAt, saved.clientLastPlayedAt];
    yield* AchievementRepo.addFacts([
      ...(minutes <= 0 && ours === null
        ? [mark(session, "untouched", createdAt)]
        : []),
      // Дату прошлого запуска Steam уже затёр этим — давность неизвестна.
      ...(!counted &&
      steamDates.some((date) => date !== null) &&
      isDormant(session, [...steamDates, ours])
        ? [mark(session, "dormant", createdAt)]
        : []),
    ]);
    return true;
  });

/** Пора ли спросить Steam о достижениях; `polledAt` — прошлый опрос этой сессии. */
export const unlocksDue = (
  session: DueSession,
  polledAt: Date | undefined,
  now: Date,
): boolean => {
  if (session.active)
    return (
      (session.state === "playing" || session.state === "idle_warning") &&
      (polledAt === undefined ||
        now.getTime() - polledAt.getTime() >= POLL_EVERY)
    );
  if (polledAt === undefined) return true;
  if (session.endedAt === null) return false;
  const last = new Date(session.endedAt.getTime() + LAST_POLL_AFTER);
  return polledAt < session.endedAt || (polledAt < last && now >= last);
};

/** Достижения Steam, открытые во время игры у нас; остальные — не наша заслуга. */
export const unlocks = (
  session: DueSession,
  start: Date,
  now: Date,
): Effect.Effect<void, never, Db | SteamApi | SteamOpenData> =>
  Effect.gen(function* () {
    const { userId, steamId, appId } = session;
    if (steamId === null || !isSteamApp(appId)) return;
    const steam = yield* SteamApi;
    const player = yield* steam.getPlayerAchievements(steamId, appId);
    if (player._tag !== "Ready" || player.unlocked.length === 0) return;

    const db = yield* Db;
    const plays = yield* db
      .select({ from: playSegments.startedAt, to: playSegments.endedAt })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.userId, userId),
          eq(playSegments.appId, appId),
          eq(playSegments.billable, true),
          gt(playSegments.endedAt, start),
        ),
      )
      .pipe(Effect.orDie);
    const isOurs = (at: number) =>
      at >= start.getTime() &&
      plays.some(
        ({ from, to }) =>
          at >= from.getTime() - UNLOCK_SLACK &&
          at <= to.getTime() + UNLOCK_SLACK,
      );

    const unlocked = player.unlocked.map(({ apiName, unlockedAt }) => ({
      apiName,
      at: new Date(unlockedAt),
    }));
    const ours = unlocked.filter(({ at }) => isOurs(at.getTime()));
    if (ours.length === 0) return;
    const latest = Math.max(...unlocked.map(({ at }) => at.getTime()));
    const fact = (
      kind: AchievementRepo.Fact["kind"],
      item: string,
      at: Date,
    ): AchievementRepo.Fact => ({ userId, kind, item, at });
    yield* AchievementRepo.addFacts([
      ...ours.map(({ apiName, at }) =>
        fact("steam-unlock", `${appId}:${apiName}`, at),
      ),
      ...(player.total >= 10 && unlocked.length * 10 >= player.total * 9
        ? [fact("steam-almost", String(appId), new Date(latest))]
        : []),
      ...(player.total >= 5 &&
      unlocked.length === player.total &&
      isOurs(latest)
        ? [fact("steam-complete", String(appId), new Date(latest))]
        : []),
    ]);

    // Редкость Steam отдаёт на сегодня: для открытого давно она могла быть другой.
    const fresh = ours.filter(({ at }) => now.getTime() - at.getTime() <= DAY);
    if (fresh.length === 0) return;
    const rarities = yield* SteamOpenData.use((data) => data.rarities(appId));
    yield* AchievementRepo.addFacts(
      fresh
        .filter(
          ({ apiName }) =>
            (rarities?.get(apiName) ?? RARE_PERCENT) < RARE_PERCENT,
        )
        .map(({ apiName, at }) =>
          fact("rare-unlock", `${appId}:${apiName}`, at),
        ),
    );
  });

/** С запасом на часовые пояса вокруг «31 октября 12:00 – 1 ноября 06:00» у игрока. */
const isHalloween = (now: Date) => {
  const day = now.getUTCDate();
  return now.getUTCMonth() === 9
    ? day >= 30
    : now.getUTCMonth() === 10 && day <= 2;
};

export const horror = (
  { userId, appId }: DueSession,
  now: Date,
): Effect.Effect<void, never, Db | SteamOpenData> =>
  Effect.gen(function* () {
    if (!isHalloween(now) || !isSteamApp(appId)) return;
    if ((yield* SteamOpenData.use((data) => data.isHorror(appId))) !== true)
      return;
    yield* AchievementRepo.addFacts([
      { userId, kind: "horror", item: String(appId), at: now },
    ]);
  });

/** Жанры, разработчик и год нужны правилам, а страницу игры игрок мог и не открывать. */
export const details = (
  appId: number,
  now: Date,
): Effect.Effect<void, never, Db | SteamStoreApi> =>
  isSteamApp(appId)
    ? resolveDetails(appId, now).pipe(Effect.orDie, Effect.asVoid)
    : Effect.void;
