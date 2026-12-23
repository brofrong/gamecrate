// Факты, о которых сервер узнаёт только от сайта. Пасхалку клиент может и выдумать, но выгоды в этом
// нет; игру и покупку сверяем с базой.
import {
  achievementFacts,
  Db,
  type SessionState,
  sessions,
  user,
  userGames,
} from "@cg/db";
import {
  isEgsAppId,
  isOwnAppId,
  type PlayedWith,
  type SiteEvent,
} from "@cg/rpc";
import { and, count, eq, inArray, like } from "drizzle-orm";
import { Effect } from "effect";
import type { StoreItem } from "../steam/SteamChartsApi";
import * as AchievementRepo from "./AchievementRepo";
import { safeTimeZone } from "./localTime";

export type PlayReport = {
  readonly sessionId: string;
  /** Случайный номер браузера; `null` — браузер не дал его сохранить. */
  readonly deviceId: string | null;
  readonly with: PlayedWith;
  readonly timeZone: string;
};

const running: ReadonlyArray<SessionState> = ["playing", "idle_warning"];

/** Номер придумывает клиент: без предела одна игра записала бы сколько угодно строк. */
const DEVICES_PER_SESSION = 10;

const hasRoom = (userId: string, sessionId: string) =>
  Db.use((db) =>
    db
      .select({ value: count() })
      .from(achievementFacts)
      .where(
        and(
          eq(achievementFacts.userId, userId),
          eq(achievementFacts.kind, "play-device"),
          like(achievementFacts.item, `${sessionId}:%`),
        ),
      ),
  ).pipe(Effect.map(([row]) => (row?.value ?? 0) < DEVICES_PER_SESSION));

/** `false` — не его игра или она не идёт: ничего не записали. */
export const playing = (
  userId: string,
  report: PlayReport,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const { sessionId, deviceId, timeZone } = report;
    const db = yield* Db;
    const [own] = yield* db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.id, sessionId),
          eq(sessions.userId, userId),
          inArray(sessions.state, [...running]),
        ),
      );
    if (own === undefined) return false;
    const fact = (kind: AchievementRepo.Fact["kind"], item: string) => ({
      userId,
      kind,
      item,
      at: now,
    });
    yield* AchievementRepo.addFacts([
      fact("played-with", report.with),
      ...(deviceId !== null && (yield* hasRoom(userId, sessionId))
        ? [fact("play-device", `${sessionId}:${deviceId}`)]
        : []),
      ...(safeTimeZone(timeZone) === timeZone
        ? [fact("play-zone", timeZone)]
        : []),
    ]);
    return true;
  }).pipe(Effect.orDie);

/** `guest-visit`, `own-link` и `invited` пишет `share/ShareGuest.ts`. */
export type Done = SiteEvent | "guest-visit" | "own-link" | "invited";

export const done = (
  userId: string,
  what: Done,
  now: Date,
): Effect.Effect<void, never, Db> =>
  AchievementRepo.addFacts([{ userId, kind: "done", item: what, at: now }]);

/** `items` — карточки «В тренде». Библиотеку надо видеть: старая покупка сошла бы за новую. */
export const wanted = (
  userId: string,
  appId: number,
  items: ReadonlyMap<number, StoreItem>,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    if (isEgsAppId(appId) || isOwnAppId(appId)) return;
    if (items.get(appId)?.store.price?._tag !== "Paid") return;
    const db = yield* Db;
    const [player] = yield* db
      .select({
        steamId: user.steamId,
        syncedAt: user.librarySyncedAt,
        hidden: user.libraryPrivate,
        owned: userGames.appId,
      })
      .from(user)
      .leftJoin(
        userGames,
        and(eq(userGames.userId, user.id), eq(userGames.appId, appId)),
      )
      .where(eq(user.id, userId));
    if (
      player === undefined ||
      player.steamId === null ||
      player.syncedAt === null ||
      player.hidden ||
      player.owned !== null
    )
      return;
    yield* AchievementRepo.addFacts([
      { userId, kind: "wanted", item: String(appId), at: now },
    ]);
  }).pipe(Effect.orDie);
