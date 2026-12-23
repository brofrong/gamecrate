import {
  type AchievementFactKind,
  achievementFacts,
  Db,
  epicAccounts,
  feedback,
  gameDetails,
  gamestoreApps,
  installJobs,
  loadBalance,
  loadEgsSettings,
  playSegments,
  sessionGuests,
  sessionLimit,
  sessionMetrics,
  sessionStageMarks,
  sessionStateMarks,
  sessionStreamPoints,
  sessions,
  sharedVersions,
  tariffGrants,
  tariffs,
  terminalStates,
  user,
  userAchievements,
  userGames,
  userStreamSettings,
} from "@cg/db";
import {
  type AchievementId,
  achievementIds,
  decodeStreamSettings,
  defaultStreamSettings,
  isEgsAppId,
  isOwnAppId,
} from "@cg/rpc";
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  max,
  min,
  ne,
  sql,
} from "drizzle-orm";
import { Effect } from "effect";
import * as AchievementRepo from "./AchievementRepo";
import { catalog } from "./catalog";
import type { Facts, GameInfo, SessionFact } from "./Facts";
import { DAY, HOUR, MINUTE, toLocalMs } from "./localTime";
import { type Play, playedApps } from "./play";
import { releaseDate } from "./releaseDate";

/** Правилам о сессиях хватает последних: проход идёт каждую минуту. */
const RECENT_SESSIONS = 20;

/** Час «Чистого канала» с запасом на минуту между проходами. */
const STREAM_WINDOW = HOUR + 5 * MINUTE;

/** Загрузка сжата, поэтому и полная установка скачивает меньше, чем ложится на диск. */
const FULL_INSTALL_SHARE = 0.2;

type ToLocal = (at: Date) => number;

const loadPlays = (userId: string, start: Date, local: ToLocal) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select({
        sessionId: playSegments.sessionId,
        appId: playSegments.appId,
        startedAt: playSegments.startedAt,
        endedAt: playSegments.endedAt,
      })
      .from(playSegments)
      .where(
        and(
          eq(playSegments.userId, userId),
          eq(playSegments.billable, true),
          gt(playSegments.endedAt, start),
        ),
      )
      .orderBy(asc(playSegments.startedAt));
    return rows.flatMap(({ sessionId, appId, startedAt, endedAt }) => {
      const from = startedAt < start ? start : startedAt;
      const ms = endedAt.getTime() - from.getTime();
      if (ms <= 0) return [];
      const begin = local(from);
      // Конец — от начала, а не через пояс: перевод часов посреди игры не меняет её длину.
      return [{ sessionId, appId, start: begin, end: begin + ms }];
    });
  });

const loadSessions = (userId: string, start: Date, local: ToLocal) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = (yield* db
      .select({
        id: sessions.id,
        appId: sessions.appId,
        state: sessions.state,
        createdAt: sessions.createdAt,
        endedAt: sessions.endedAt,
        stopRequestedAt: sessions.stopRequestedAt,
        failReason: sessions.failReason,
        shareCode: sessions.shareCode,
        gameEnd: sessionMetrics.gameEnd,
        installState: installJobs.state,
        installedAt: installJobs.updatedAt,
        downloaded: installJobs.bytesDownloaded,
      })
      .from(sessions)
      .leftJoin(sessionMetrics, eq(sessionMetrics.sessionId, sessions.id))
      .leftJoin(installJobs, eq(installJobs.id, sessions.installJobId))
      .where(and(eq(sessions.userId, userId), gte(sessions.createdAt, start)))
      .orderBy(desc(sessions.createdAt))
      .limit(RECENT_SESSIONS)).toReversed();
    if (rows.length === 0) return { rows, facts: [] };

    const ids = rows.map(({ id }) => id);
    const installed = rows
      .filter(({ installState }) => installState === "done")
      .map(({ appId }) => appId);
    const [marks, visible, onWorkers, shared] = yield* Effect.all([
      db
        .select()
        .from(sessionStateMarks)
        .where(inArray(sessionStateMarks.sessionId, ids))
        .orderBy(asc(sessionStateMarks.at), asc(sessionStateMarks.id)),
      db
        .select({
          sessionId: sessionStageMarks.sessionId,
          at: sessionStageMarks.at,
        })
        .from(sessionStageMarks)
        .where(
          and(
            inArray(sessionStageMarks.sessionId, ids),
            eq(sessionStageMarks.stage, "visible"),
          ),
        ),
      installed.length === 0
        ? Effect.succeed([])
        : db
            .select({
              appId: gamestoreApps.appId,
              size: max(gamestoreApps.sizeBytes),
            })
            .from(gamestoreApps)
            .where(inArray(gamestoreApps.appId, installed))
            .groupBy(gamestoreApps.appId),
      installed.length === 0
        ? Effect.succeed([])
        : db
            .select({
              appId: sharedVersions.appId,
              size: max(sharedVersions.sizeBytes),
            })
            .from(sharedVersions)
            .where(inArray(sharedVersions.appId, installed))
            .groupBy(sharedVersions.appId),
    ]);
    const visibleAt = new Map(visible.map((row) => [row.sessionId, row.at]));
    const sizeOf = (appId: number) =>
      Math.max(
        0,
        ...[...onWorkers, ...shared]
          .filter((row) => row.appId === appId)
          .map((row) => row.size ?? 0),
      );

    const facts = rows.map((row): SessionFact => {
      const own = marks.filter((mark) => mark.sessionId === row.id);
      const ended = terminalStates.includes(row.state);
      const stopped = own.findIndex(
        ({ state }) => state === "stopping" || terminalStates.includes(state),
      );
      const size = sizeOf(row.appId);
      const shown = visibleAt.get(row.id);
      return {
        id: row.id,
        appId: row.appId,
        createdAt: local(row.createdAt),
        ended,
        stopRequested: row.stopRequestedAt !== null,
        quit: row.gameEnd === "quit",
        idledOut:
          ended &&
          own[stopped - 1]?.state === "idle_warning" &&
          row.stopRequestedAt === null &&
          // Лимит, пропавший браузер и сбои оставляют причину, простой — нет.
          row.failReason === null &&
          row.gameEnd !== "quit" &&
          row.gameEnd !== "crash" &&
          row.gameEnd !== "error",
        marks: own.map(({ state, at }) => ({ state, at: local(at) })),
        visibleAt: shown === undefined ? null : local(shown),
        shared: row.shareCode !== null,
        installedBytes:
          row.installState === "done" &&
          row.installedAt !== null &&
          row.installedAt >= row.createdAt &&
          (row.downloaded ?? 0) >= size * FULL_INSTALL_SHARE &&
          size > 0
            ? size
            : null,
        limitLeftMs: null,
      };
    });
    return { rows, facts };
  });

const storeOf = (appId: number): GameInfo["store"] => {
  if (isOwnAppId(appId)) return "own";
  return isEgsAppId(appId) ? "epic" : "steam";
};

const loadGames = (appIds: ReadonlyArray<number>) =>
  Effect.gen(function* () {
    if (appIds.length === 0) return new Map<number, GameInfo>();
    const db = yield* Db;
    const rows = yield* db
      .select({
        appId: gameDetails.appId,
        genres: gameDetails.genres,
        developers: gameDetails.developers,
        releaseDate: gameDetails.releaseDate,
        metacritic: gameDetails.metacriticScore,
      })
      .from(gameDetails)
      .where(inArray(gameDetails.appId, [...appIds]));
    const details = new Map(rows.map((row) => [row.appId, row]));
    return new Map(
      appIds.map((appId): [number, GameInfo] => {
        const row = details.get(appId);
        return [
          appId,
          {
            store: storeOf(appId),
            genres: row?.genres ?? [],
            developers: row?.developers ?? [],
            release: releaseDate(row?.releaseDate ?? null),
            metacritic: row?.metacritic ?? null,
          },
        ];
      }),
    );
  });

/** Есть ли игра, в которую до этого игрока здесь никто не играл — за всю историю, не с нуля. */
const isPioneer = (
  userId: string,
  plays: ReadonlyArray<Play>,
  local: ToLocal,
) =>
  Effect.gen(function* () {
    const apps = [...playedApps(plays)];
    if (apps.length === 0) return false;
    const db = yield* Db;
    const others = new Map(
      (yield* db
        .select({
          appId: playSegments.appId,
          first: min(playSegments.startedAt),
        })
        .from(playSegments)
        .where(
          and(
            inArray(playSegments.appId, apps),
            ne(playSegments.userId, userId),
            eq(playSegments.billable, true),
          ),
        )
        .groupBy(playSegments.appId)).map((row) => [row.appId, row.first]),
    );
    return apps.some((appId) => {
      const first = others.get(appId) ?? null;
      return (
        first === null ||
        plays.some((play) => play.appId === appId && play.start < local(first))
      );
    });
  });

const loadGuests = (userId: string, start: Date) =>
  Db.use((db) =>
    db
      .select({
        kbControl: sessionGuests.kbControl,
        mkControl: sessionGuests.mkControl,
        slot: sessionGuests.slot,
        kickedAt: sessionGuests.kickedAt,
      })
      .from(sessionGuests)
      .innerJoin(sessions, eq(sessions.id, sessionGuests.sessionId))
      .where(
        and(
          eq(sessions.userId, userId),
          gte(sessionGuests.joinedAt, start),
          isNotNull(sessionGuests.lastSeenAt),
        ),
      ),
  ).pipe(
    Effect.map((rows) =>
      rows.map(({ kbControl, mkControl, slot, kickedAt }) => ({
        // Гость с мышью получает и клавиатуру, отдельной отметки у него нет.
        keyboard: kbControl || mkControl,
        mouse: mkControl,
        gamepad: slot !== null,
        kicked: kickedAt !== null,
      })),
    ),
  );

/** Гость заглянул и ушёл — ещё не сыграли вместе. */
const PLAYED_TOGETHER = 5 * MINUTE;

const loadFriendSessions = (userId: string) =>
  Db.use((db) =>
    db
      .select({
        key: sessionGuests.friendKey,
        value: countDistinct(sessionGuests.sessionId),
      })
      .from(sessionGuests)
      .innerJoin(sessions, eq(sessions.id, sessionGuests.sessionId))
      .where(
        and(
          eq(sessions.userId, userId),
          isNotNull(sessionGuests.friendKey),
          sql`${sessionGuests.lastSeenAt} - ${sessionGuests.joinedAt} >= make_interval(secs => ${PLAYED_TOGETHER / 1000})`,
        ),
      )
      .groupBy(sessionGuests.friendKey),
  ).pipe(Effect.map((rows) => Math.max(0, ...rows.map(({ value }) => value))));

const loadBought = (userId: string) =>
  Db.use((db) =>
    db
      .select({ appId: userGames.appId })
      .from(achievementFacts)
      .innerJoin(
        userGames,
        and(
          eq(userGames.userId, achievementFacts.userId),
          eq(sql`${userGames.appId}::text`, achievementFacts.item),
        ),
      )
      .where(
        and(
          eq(achievementFacts.userId, userId),
          eq(achievementFacts.kind, "wanted"),
        ),
      )
      .limit(1),
  ).pipe(Effect.map((rows) => rows.length > 0));

const loadStream = (sessionId: string | undefined, until: Date) =>
  sessionId === undefined
    ? Effect.succeed([])
    : Db.use((db) =>
        db
          .select({
            at: sessionStreamPoints.at,
            loss: sessionStreamPoints.lossPercent,
            gpu: sessionStreamPoints.gpuPercent,
          })
          .from(sessionStreamPoints)
          .where(
            and(
              eq(sessionStreamPoints.sessionId, sessionId),
              gte(
                sessionStreamPoints.at,
                new Date(until.getTime() - STREAM_WINDOW),
              ),
            ),
          )
          .orderBy(asc(sessionStreamPoints.at)),
      ).pipe(
        Effect.map((rows) =>
          rows.map((row) => ({ ...row, at: row.at.getTime() })),
        ),
      );

const loadTariff = (userId: string, start: Date, now: Date) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const balance = yield* loadBalance(userId, now);
    const grants = yield* db
      .select({
        price: tariffs.priceRub,
        startsAt: tariffGrants.startsAt,
        endsAt: tariffGrants.endsAt,
      })
      .from(tariffGrants)
      .innerJoin(tariffs, eq(tariffs.id, tariffGrants.tariffId))
      .where(eq(tariffGrants.userId, userId))
      .orderBy(asc(tariffGrants.startsAt));
    let paidMs = 0;
    let paidNow = false;
    grants.forEach(({ price, startsAt, endsAt }, index) => {
      if ((price ?? 0) <= 0) return;
      const end = Math.min(
        endsAt?.getTime() ?? Number.POSITIVE_INFINITY,
        grants[index + 1]?.startsAt.getTime() ?? Number.POSITIVE_INFINITY,
      );
      paidNow ||= startsAt <= now && end > now.getTime();
      paidMs += Math.max(
        0,
        Math.min(end, now.getTime()) -
          Math.max(startsAt.getTime(), start.getTime()),
      );
    });
    return {
      paidTariff: paidNow,
      paidDays: Math.floor(paidMs / DAY),
      minutesLeftMs: balance.remainingMs,
      maxSessionMinutes: balance.tariff.maxSessionMinutes,
    };
  });

const loadAccount = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [[account], [epic], [library], [stream]] = yield* Effect.all([
      db
        .select({ steamId: user.steamId, createdAt: user.createdAt })
        .from(user)
        .where(eq(user.id, userId)),
      db
        .select({ userId: epicAccounts.userId })
        .from(epicAccounts)
        .where(eq(epicAccounts.userId, userId)),
      db
        .select({ size: count() })
        .from(userGames)
        .where(eq(userGames.userId, userId)),
      db
        .select({ value: userStreamSettings.value })
        .from(userStreamSettings)
        .where(eq(userStreamSettings.userId, userId)),
    ]);
    const { quality, bitrateMbps, resolution } = decodeStreamSettings(
      stream?.value,
    );
    return {
      createdAt: account?.createdAt ?? new Date(0),
      steamLinked: (account?.steamId ?? null) !== null,
      epicLinked: epic !== undefined,
      librarySize: library?.size ?? 0,
      tunedStream:
        quality !== defaultStreamSettings.quality ||
        bitrateMbps !== defaultStreamSettings.bitrateMbps ||
        resolution !== defaultStreamSettings.resolution,
    };
  });

const loadFeedback = (userId: string, start: Date) =>
  Db.use((db) =>
    db
      .select({
        kind: feedback.kind,
        value: count(),
        confirmed: count(feedback.confirmedAt),
      })
      .from(feedback)
      .where(and(eq(feedback.userId, userId), gte(feedback.createdAt, start)))
      .groupBy(feedback.kind),
  ).pipe(
    Effect.map((rows) => {
      const of = (kind: string) => rows.find((row) => row.kind === kind);
      return {
        surveys: of("survey")?.value ?? 0,
        bugReports: of("bug")?.value ?? 0,
        confirmedBugs: of("bug")?.confirmed ?? 0,
      };
    }),
  );

const isAchievementId = (id: string): id is AchievementId =>
  (achievementIds as ReadonlyArray<string>).includes(id);

const loadOpened = (userId: string) =>
  Db.use((db) =>
    db
      .select({ id: userAchievements.achievementId })
      .from(userAchievements)
      .where(
        and(
          eq(userAchievements.userId, userId),
          isNotNull(userAchievements.openedAt),
        ),
      ),
  ).pipe(
    Effect.map((rows) => {
      const rules = rows.flatMap(({ id }) =>
        isAchievementId(id) ? [catalog[id]] : [],
      );
      return {
        total: rules.length,
        secret: rules.filter((rule) => rule.secret).length,
        holidays: rules.filter((rule) => rule.section === "holidays").length,
      };
    }),
  );

/** Номер устройства двоеточия не содержит (`PlayerFacts.ts`), id сессии — тоже. */
const splitPair = (item: string) => {
  const colon = item.lastIndexOf(":");
  return [item.slice(0, colon), item.slice(colon + 1)] as const;
};

const loadMarks = (userId: string, local: ToLocal, now: Date) =>
  Db.use((db) =>
    db
      .select()
      .from(achievementFacts)
      .where(eq(achievementFacts.userId, userId)),
  ).pipe(
    Effect.map((rows) => {
      const of = (kind: AchievementFactKind) =>
        rows.filter((row) => row.kind === kind);
      const items = (kind: AchievementFactKind) =>
        new Set(of(kind).map(({ item }) => item));
      const games = (kind: AchievementFactKind) =>
        of(kind).map(({ item, at }) => ({
          appId: Number(item),
          at: local(at),
        }));
      return {
        untouched: games("untouched"),
        dormant: games("dormant"),
        trending: games("trending"),
        unlocks: of("steam-unlock").map(({ at }) => local(at)),
        steamAlmost: of("steam-almost").length > 0,
        steamComplete: of("steam-complete").length > 0,
        guestMinutes: of("guest-minute").map(({ item, at }) => ({
          sessionId: splitPair(item)[0],
          at: local(at),
        })),
        guestsTogether: Math.max(
          0,
          ...of("guests-together").map(({ item }) => Number(item)),
        ),
        playedWith: items("played-with"),
        done: items("done"),
        devices: of("play-device").map(({ item }) => {
          const [sessionId, deviceId] = splitPair(item);
          return { sessionId, deviceId };
        }),
        zoneShifts: new Set(
          of("play-zone").map(({ item }) => toLocalMs(now, item) - +now),
        ),
        rareUnlock: of("rare-unlock").length > 0,
        horror: new Set(of("horror").map(({ item }) => Number(item))),
      };
    }),
  );

/** Факты игрока для правил; `start` — момент старта раздела. */
export const load = (
  userId: string,
  start: Date,
  now: Date,
): Effect.Effect<Facts, never, Db> =>
  Effect.gen(function* () {
    const timeZone = yield* AchievementRepo.timeZoneOf(userId);
    const seenUntil = yield* AchievementRepo.seenUntil(userId);
    const local: ToLocal = (at) => toLocalMs(at, timeZone);

    const [
      plays,
      recent,
      marks,
      guests,
      friendSessions,
      bought,
      tariff,
      account,
      egs,
      notes,
      opened,
    ] = yield* Effect.all(
      [
        loadPlays(userId, start, local),
        loadSessions(userId, start, local),
        loadMarks(userId, local, now),
        loadGuests(userId, start),
        loadFriendSessions(userId),
        loadBought(userId),
        loadTariff(userId, start, now),
        loadAccount(userId),
        loadEgsSettings,
        loadFeedback(userId, start),
        loadOpened(userId),
      ],
      { concurrency: 4 },
    );

    const last = recent.rows.at(-1);
    const lastEnded =
      last !== undefined && terminalStates.includes(last.state)
        ? last.endedAt
        : null;
    const limits = new Map(
      yield* Effect.forEach(
        recent.rows.flatMap(({ id, state, endedAt }) =>
          terminalStates.includes(state) &&
          endedAt !== null &&
          (seenUntil === null || endedAt >= seenUntil)
            ? [{ id, endedAt }]
            : [],
        ),
        ({ id, endedAt }) =>
          sessionLimit(userId, id, endedAt).pipe(
            Effect.map((limit) => [id, limit?.remainingMs ?? null] as const),
          ),
      ),
    );
    const [games, pioneer, stream] = yield* Effect.all(
      [
        loadGames([...playedApps(plays)]),
        isPioneer(userId, plays, local),
        loadStream(last?.id, lastEnded ?? now),
      ],
      { concurrency: 3 },
    );
    const { createdAt, ...links } = account;

    return {
      now: local(now),
      registeredAt: local(createdAt),
      plays,
      activeSessionId:
        recent.rows.find(({ state }) => !terminalStates.includes(state))?.id ??
        null,
      sessions: recent.facts.map((session) => ({
        ...session,
        limitLeftMs: limits.get(session.id) ?? null,
      })),
      games,
      guests,
      ...marks,
      friendSessions,
      bought,
      pioneer,
      stream,
      ...links,
      epicEnabled: egs.enabled,
      ...tariff,
      ...notes,
      opened,
    };
  }).pipe(Effect.orDie);
