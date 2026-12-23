// Steam Store и достижения запрашиваются параллельно, и ни один сбой не роняет ответ.
// Схема достижений кэшируется, открытые запрашиваются при каждом открытии.
import {
  Db,
  egsGameOf,
  egsNotRunnable,
  gameAvailable,
  games,
  gamestoreApps,
  loadCloudSettings,
  loadEgsSettings,
  playSegments,
  type Role,
  sessions,
  sharedVersions,
  userGames,
} from "@cg/db";
import {
  type GameAchievements,
  type GameDetails,
  GameNotFound,
  type GameSessionEntry,
  type GameView,
  isEgsAppId,
  isOwnAppId,
  type LaunchRisk,
  ownGameAssetUrl,
  ProtonTier,
} from "@cg/rpc";
import { and, desc, eq, inArray, isNull, max, ne } from "drizzle-orm";
import { Effect, Schema } from "effect";
import * as AntiCheatRepo from "../antiCheat/AntiCheatRepo";
import { SteamApi } from "../steam/SteamApi";
import { SteamStoreApi } from "../steam/SteamStoreApi";
import * as CloudRepo from "./CloudRepo";
import * as GameDetailsRepo from "./GameDetailsRepo";
import { coverUrl } from "./LibraryService";
import { riskOf } from "./launchRisk";
import * as OwnGamesRepo from "./OwnGamesRepo";
import { sessionDurationMinutes } from "./RecentRepo";
import { SteamCharts } from "./SteamCharts";

const isProtonTier = Schema.is(ProtonTier);

const sessionsLimit = 10;

/** Steam Store `Unavailable` — отдаётся устаревшая запись кэша, если она есть. */
const resolveDetails = (appId: number, now: Date) =>
  Effect.gen(function* () {
    const cached = yield* GameDetailsRepo.get(appId);
    if (cached !== null && GameDetailsRepo.fresh(cached, now)) return cached;
    const store = yield* SteamStoreApi;
    const lookup = yield* store.fetchDetails(appId);
    if (lookup._tag === "Unavailable") return cached;
    yield* GameDetailsRepo.upsert(appId, lookup, now);
    return yield* GameDetailsRepo.get(appId);
  });

const resolveAchievements = (
  appId: number,
  steamId: string | null,
  details: GameDetails | null,
  cached: GameDetailsRepo.CachedDetails | null,
  now: Date,
): Effect.Effect<GameAchievements, never, Db | SteamApi> =>
  Effect.gen(function* () {
    if (steamId === null) return { _tag: "Unlinked" } as const;
    if (details === null || details.achievementsTotal === 0)
      return { _tag: "None" } as const;
    const steam = yield* SteamApi;

    const schemaFresh =
      cached?.achievementsFetchedAt != null &&
      now.getTime() - cached.achievementsFetchedAt.getTime() <
        GameDetailsRepo.DETAILS_TTL_MS;
    const [schema, player] = yield* Effect.all(
      [
        schemaFresh
          ? GameDetailsRepo.listAchievements(appId)
          : steam.getAchievementSchema(appId).pipe(
              Effect.tap((rows) =>
                rows === null
                  ? Effect.void
                  : GameDetailsRepo.replaceAchievements(appId, rows, now),
              ),
              Effect.map((rows) => rows ?? []),
            ),
        steam.getPlayerAchievements(steamId, appId),
      ],
      { concurrency: "unbounded" },
    );

    if (player._tag !== "Ready") return player;
    // Схема не пришла (сеть, таймаут, пустой ответ) — без неё нечего рисовать:
    // «0 из 54» над пустой сеткой хуже, чем отсутствие панели.
    if (schema.length === 0) return { _tag: "None" } as const;
    const byApiName = new Map(schema.map((row) => [row.apiName, row]));
    const unlockedAt = new Map(
      player.unlocked.map((entry) => [entry.apiName, entry.unlockedAt]),
    );
    const unlocked = player.unlocked
      .flatMap((entry) => {
        const row = byApiName.get(entry.apiName);
        return row === undefined
          ? []
          : [
              {
                apiName: row.apiName,
                name: row.name,
                description: row.description,
                icon: row.icon,
                unlockedAt: entry.unlockedAt,
              },
            ];
      })
      .sort((a, b) => b.unlockedAt.localeCompare(a.unlockedAt));
    const locked = schema
      .filter((row) => !unlockedAt.has(row.apiName))
      .map((row) => ({
        apiName: row.apiName,
        name: row.name,
        description: row.description,
        iconGray: row.iconGray,
        hidden: row.hidden,
      }));
    return {
      _tag: "Ready",
      total: details.achievementsTotal,
      unlocked,
      locked,
    } as const;
  });

const userSessions = (
  userId: string,
  appId: number,
  now: Date,
): Effect.Effect<ReadonlyArray<GameSessionEntry>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        endedAt: sessions.endedAt,
      })
      .from(sessions)
      .where(
        and(
          eq(sessions.userId, userId),
          eq(sessions.appId, appId),
          ne(sessions.state, "failed"),
        ),
      )
      .orderBy(desc(sessions.createdAt))
      .limit(sessionsLimit);
    if (rows.length === 0) return [];
    const segments = yield* db
      .select({
        sessionId: playSegments.sessionId,
        startedAt: playSegments.startedAt,
        endedAt: playSegments.endedAt,
      })
      .from(playSegments)
      .where(
        and(
          inArray(
            playSegments.sessionId,
            rows.map((row) => row.id),
          ),
          eq(playSegments.open, false),
        ),
      );
    const bySession = new Map<
      string,
      Array<{ startedAt: Date; endedAt: Date }>
    >();
    for (const segment of segments) {
      const list = bySession.get(segment.sessionId) ?? [];
      list.push({ startedAt: segment.startedAt, endedAt: segment.endedAt });
      bySession.set(segment.sessionId, list);
    }
    return rows.map((row) => ({
      id: row.id,
      startedAt: row.createdAt.toISOString(),
      minutes: sessionDurationMinutes(row, bySession.get(row.id) ?? [], now),
    }));
  }).pipe(Effect.orDie);

/**
 * Удаляемая или без готовой версии своя игра — `GameNotFound` для всех; неопубликованная —
 * для всех, кроме админа: он проверяет сборку до игроков.
 */
const ownGameView = (
  userId: string,
  admin: boolean,
  appId: number,
  now: Date,
): Effect.Effect<GameView, GameNotFound, Db> =>
  Effect.gen(function* () {
    const card = yield* OwnGamesRepo.ownGameCard(appId, {
      includeHidden: admin,
    });
    if (card === undefined || card.version === null || card.deletingAt !== null)
      return yield* new GameNotFound({ appId });
    const [playtime, sessionList, available] = yield* Effect.all(
      [
        OwnGamesRepo.ownPlaytimeMinutes(userId, [appId]),
        userSessions(userId, appId, now),
        gameAvailable(userId, appId, now),
      ],
      { concurrency: "unbounded" },
    );
    return {
      appId,
      name: card.name,
      coverUrl: coverUrl(appId),
      cloud: { _tag: "Ready" },
      protonTier: "pending",
      inLibrary: true,
      playtimeMinutes: playtime.get(appId) ?? 0,
      sizeBytes: null,
      lastSession: sessionList[0] ?? null,
      sessions: sessionList,
      details: null,
      achievements: { _tag: "None" },
      available,
      own: {
        description: card.description,
        controls: card.controls,
        source: card.source,
        screenshots: card.screenshots.map((file) =>
          ownGameAssetUrl(appId, file),
        ),
        published: card.published,
      },
    };
  });

const launchRisk = (
  store: "steam" | "epic",
  storeId: string,
  tier: ProtonTier,
): Effect.Effect<LaunchRisk | undefined, never, Db> =>
  AntiCheatRepo.antiCheatsOf(store, storeId).pipe(
    Effect.map((names) => riskOf(names, tier)),
  );

/**
 * Выключенный магазин EGS — `GameNotFound`: на сайте EGS тогда не виден вовсе.
 * В отличие от своей игры, `inLibrary` — настоящая проверка `user_games`: магазин EGS
 * открыт не всем сразу.
 * Облако и размер — как у своей игры: `CloudRepo` для EGS не считается.
 */
const egsGameView = (
  userId: string,
  appId: number,
  now: Date,
): Effect.Effect<GameView, GameNotFound, Db> =>
  Effect.gen(function* () {
    const settings = yield* loadEgsSettings;
    if (!settings.enabled) return yield* new GameNotFound({ appId });
    const row = yield* egsGameOf(appId);
    if (row === undefined) return yield* new GameNotFound({ appId });
    const db = yield* Db;
    const [owned, playtime, sessionList, available, risk] = yield* Effect.all(
      [
        db
          .select({ appId: userGames.appId })
          .from(userGames)
          .where(and(eq(userGames.userId, userId), eq(userGames.appId, appId)))
          .pipe(Effect.orDie),
        OwnGamesRepo.ownPlaytimeMinutes(userId, [appId]),
        userSessions(userId, appId, now),
        gameAvailable(userId, appId, now),
        launchRisk("epic", row.namespace, "pending"),
      ],
      { concurrency: "unbounded" },
    );
    return {
      appId,
      name: row.title,
      // Не Steam CDN: там для appId EGS гарантированный 404. На пустую строку
      // фронт показывает заглушку (`GameCover`).
      coverUrl: row.coverUrl ?? "",
      cloud: { _tag: "Ready" },
      protonTier: "pending",
      inLibrary: owned.length > 0,
      playtimeMinutes: playtime.get(appId) ?? 0,
      sizeBytes: null,
      lastSession: sessionList[0] ?? null,
      sessions: sessionList,
      details: null,
      achievements: { _tag: "None" },
      available,
      own: null,
      egs: {
        appName: row.appName,
        developer: row.developer,
        description: row.description,
        heroUrl: row.heroUrl,
        notRunnable: egsNotRunnable(row),
      },
      ...(risk !== undefined ? { risk } : {}),
    };
  });

const largerSize = (
  a: number | null | undefined,
  b: number | null | undefined,
): number | null => (a == null ? (b ?? null) : b == null ? a : Math.max(a, b));

export const gameView = (
  userId: string,
  role: Role,
  steamId: string | null,
  appId: number,
  now: Date,
): Effect.Effect<
  GameView,
  GameNotFound,
  Db | SteamStoreApi | SteamApi | SteamCharts
> =>
  Effect.gen(function* () {
    if (isOwnAppId(appId))
      return yield* ownGameView(userId, role === "admin", appId, now);
    if (isEgsAppId(appId)) return yield* egsGameView(userId, appId, now);
    const db = yield* Db;
    const [gameRow] = yield* db
      .select({ name: games.name, protonTier: games.protonTier })
      .from(games)
      .where(eq(games.appId, appId))
      .pipe(Effect.orDie);
    if (gameRow === undefined) return yield* new GameNotFound({ appId });

    const protonTier = isProtonTier(gameRow.protonTier)
      ? gameRow.protonTier
      : "pending";
    const [
      owned,
      installed,
      shared,
      cloud,
      sessionList,
      cached,
      available,
      risk,
    ] = yield* Effect.all(
      [
        db
          .select({ playtimeMinutes: userGames.playtimeMinutes })
          .from(userGames)
          .where(and(eq(userGames.userId, userId), eq(userGames.appId, appId)))
          .pipe(Effect.orDie),
        // Игра может стоять на нескольких серверах и в общей библиотеке разных
        // сборок — берём наибольший размер.
        db
          .select({ sizeBytes: max(gamestoreApps.sizeBytes) })
          .from(gamestoreApps)
          .where(eq(gamestoreApps.appId, appId))
          .pipe(Effect.orDie),
        // Как в `cloudStatuses`: выключенный режим и удаляемые версии не в счёт.
        loadCloudSettings.pipe(
          Effect.flatMap((settings) =>
            settings.sharedLibrary.enabled
              ? db
                  .select({ sizeBytes: max(sharedVersions.sizeBytes) })
                  .from(sharedVersions)
                  .where(
                    and(
                      eq(sharedVersions.appId, appId),
                      isNull(sharedVersions.deletingAt),
                    ),
                  )
                  .pipe(Effect.orDie)
              : Effect.succeed([]),
          ),
        ),
        CloudRepo.cloudStatuses([appId]),
        userSessions(userId, appId, now),
        resolveDetails(appId, now),
        gameAvailable(userId, appId, now),
        launchRisk("steam", String(appId), protonTier),
      ],
      { concurrency: "unbounded" },
    );
    const details = cached?.details ?? null;
    const achievements = yield* resolveAchievements(
      appId,
      steamId,
      details,
      cached,
      now,
    );

    const store = (yield* SteamCharts.use(
      (charts) => charts.current,
    )).items.get(appId)?.store;

    return {
      appId,
      name: gameRow.name,
      coverUrl: coverUrl(appId),
      cloud: CloudRepo.cloudStatusOf(cloud, appId),
      protonTier,
      inLibrary: owned.length > 0,
      playtimeMinutes: owned[0]?.playtimeMinutes ?? 0,
      sizeBytes: largerSize(installed[0]?.sizeBytes, shared[0]?.sizeBytes),
      lastSession: sessionList[0] ?? null,
      sessions: sessionList,
      details,
      achievements,
      available,
      own: null,
      ...(risk !== undefined ? { risk } : {}),
      ...(store !== undefined ? { store } : {}),
    };
  });
