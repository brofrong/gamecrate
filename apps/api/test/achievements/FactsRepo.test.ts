import { describe, expect, it } from "bun:test";
import {
  achievementFacts,
  achievementPlayers,
  Db,
  epicAccounts,
  feedback,
  gameDetails,
  gamestoreApps,
  installJobs,
  playSegments,
  sessionGuests,
  sessionMetrics,
  sessionStageMarks,
  sessionStreamPoints,
  tariffGrants,
  tariffs,
  userAchievements,
  userGames,
  userStreamSettings,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import { EGS_APP_ID_MIN, OWN_APP_ID_MIN } from "@cg/rpc";
import { Effect } from "effect";
import * as AchievementRepo from "../../src/achievements/AchievementRepo";
import * as FactsRepo from "../../src/achievements/FactsRepo";
import { MINUTE } from "../../src/achievements/localTime";
import { seedGames, seedSession, seedUser, seedWorker, START } from "./seed";
import { at } from "./facts";

const run = <A, E>(effect: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(effect.pipe(Effect.provide(DbTest)));

const NOW = new Date("2026-12-26T12:00:00Z");
const load = FactsRepo.load("u1", START, NOW);
const zone = (timeZone: string) =>
  Db.use((db) =>
    db.insert(achievementPlayers).values({ userId: "u1", timeZone }),
  );

describe("FactsRepo.load", () => {
  it("новый игрок: пусто, всё в московском времени", async () => {
    const facts = await run(seedUser("u1").pipe(Effect.andThen(load)));
    expect(facts).toMatchObject({
      now: at("2026-12-26 15:00"),
      registeredAt: at("2026-10-26 13:00"),
      plays: [],
      sessions: [],
      steamLinked: false,
      epicLinked: false,
      librarySize: 0,
      tunedStream: false,
      paidTariff: false,
      paidDays: 0,
      minutesLeftMs: null,
      maxSessionMinutes: null,
      pioneer: false,
    });
  });

  it("берёт игру после старта, режет отрезок стартом и переводит в пояс игрока", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* zone("Asia/Vladivostok");
        yield* seedSession(
          {
            id: "before",
            userId: "u1",
            appId: 1,
            createdAt: new Date("2026-12-24T10:00:00Z"),
          },
          { play: ["2026-12-24T10:00:00Z", "2026-12-24T12:00:00Z"] },
        );
        yield* seedSession(
          {
            id: "across",
            userId: "u1",
            appId: 1,
            createdAt: new Date("2026-12-24T23:00:00Z"),
          },
          { play: ["2026-12-24T23:00:00Z", "2026-12-25T00:30:00Z"] },
        );
        yield* seedSession(
          {
            id: "after",
            userId: "u1",
            appId: 2,
            createdAt: new Date("2026-12-26T10:00:00Z"),
          },
          { play: ["2026-12-26T10:00:00Z", "2026-12-26T11:00:00Z"] },
        );
        return yield* load;
      }),
    );
    expect(facts.plays).toEqual([
      {
        sessionId: "across",
        appId: 1,
        start: at("2026-12-25 10:00"),
        end: at("2026-12-25 10:30"),
      },
      {
        sessionId: "after",
        appId: 2,
        start: at("2026-12-26 20:00"),
        end: at("2026-12-26 21:00"),
      },
    ]);
    expect(facts.sessions.map(({ id }) => id)).toEqual(["after"]);
  });

  it("неоплачиваемый отрезок и чужая игра не в счёт", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedUser("u2");
        yield* seedSession({
          id: "s",
          userId: "u1",
          appId: 1,
          createdAt: START,
        });
        const db = yield* Db;
        yield* db.insert(playSegments).values({
          sessionId: "s",
          userId: "u1",
          appId: 1,
          startedAt: new Date("2026-12-25T10:00:00Z"),
          endedAt: new Date("2026-12-25T11:00:00Z"),
          billable: false,
          open: false,
        });
        yield* seedSession(
          { id: "s2", userId: "u2", appId: 1, createdAt: START },
          { play: ["2026-12-25T10:00:00Z", "2026-12-25T11:00:00Z"] },
        );
        return yield* load;
      }),
    );
    expect(facts.plays).toEqual([]);
  });

  it("подробности сессии: чем закончилась, окно игры, ссылка", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedSession(
          {
            id: "idle",
            userId: "u1",
            appId: 1,
            createdAt: new Date("2026-12-25T10:00:00Z"),
            endedAt: new Date("2026-12-25T11:00:00Z"),
          },
          {
            marks: [
              ["queued", "2026-12-25T10:00:00Z"],
              ["playing", "2026-12-25T10:01:00Z"],
              ["idle_warning", "2026-12-25T10:55:00Z"],
              ["stopping", "2026-12-25T11:00:00Z"],
              ["ended", "2026-12-25T11:00:05Z"],
            ],
          },
        );
        yield* seedSession(
          {
            id: "limit",
            userId: "u1",
            appId: 1,
            createdAt: new Date("2026-12-25T12:00:00Z"),
            endedAt: new Date("2026-12-25T13:00:00Z"),
            failReason: "Закончились минуты",
          },
          {
            marks: [
              ["idle_warning", "2026-12-25T12:55:00Z"],
              ["ended", "2026-12-25T13:00:00Z"],
            ],
          },
        );
        yield* seedSession({
          id: "quit",
          userId: "u1",
          appId: 1,
          createdAt: new Date("2026-12-25T14:00:00Z"),
          shareCode: "abc123",
          endedAt: new Date("2026-12-25T15:00:00Z"),
        });
        const db = yield* Db;
        yield* seedWorker("w1");
        yield* db.insert(sessionMetrics).values({
          sessionId: "quit",
          appId: 1,
          workerId: "w1",
          gpuName: "GPU",
          slots: 1,
          gameSeconds: 10,
          vramSource: "none",
          gameEnd: "quit",
        });
        yield* db.insert(sessionStageMarks).values({
          sessionId: "quit",
          stage: "visible",
          at: new Date("2026-12-25T14:00:20Z"),
        });
        return yield* load;
      }),
    );
    const [idle, limit, quit] = facts.sessions;
    expect(idle).toMatchObject({
      id: "idle",
      ended: true,
      idledOut: true,
      quit: false,
    });
    expect(idle?.marks[1]).toEqual({
      state: "playing",
      at: at("2026-12-25 13:01"),
    });
    expect(limit).toMatchObject({ id: "limit", idledOut: false });
    expect(quit).toMatchObject({
      id: "quit",
      quit: true,
      shared: true,
      visibleAt: at("2026-12-25 17:00") + 20_000,
      idledOut: false,
    });
  });

  it("установка считается, когда игру скачали целиком ради этой сессии", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedWorker("w1");
        yield* seedGames(1, 2);
        const db = yield* Db;
        yield* db.insert(gamestoreApps).values([
          { workerId: "w1", appId: 1, sizeBytes: 120e9, buildId: "1" },
          { workerId: "w1", appId: 2, sizeBytes: 120e9, buildId: "1" },
        ]);
        yield* db.insert(installJobs).values([
          {
            id: "full",
            appId: 1,
            userId: "u1",
            state: "done",
            bytesDownloaded: 24e9,
            updatedAt: new Date("2026-12-25T11:00:00Z"),
          },
          {
            id: "update",
            appId: 2,
            userId: "u1",
            state: "done",
            bytesDownloaded: 23e9,
            updatedAt: new Date("2026-12-25T13:00:00Z"),
          },
        ]);
        yield* seedSession({
          id: "a",
          userId: "u1",
          appId: 1,
          installJobId: "full",
          createdAt: new Date("2026-12-25T10:00:00Z"),
        });
        yield* seedSession({
          id: "b",
          userId: "u1",
          appId: 2,
          installJobId: "update",
          createdAt: new Date("2026-12-25T12:00:00Z"),
        });
        return yield* load;
      }),
    );
    expect(facts.sessions.map((s) => s.installedBytes)).toEqual([120e9, null]);
  });

  it("гости: только те, кто был на связи", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedSession({
          id: "s",
          userId: "u1",
          appId: 1,
          createdAt: START,
        });
        const db = yield* Db;
        const guest = (id: string, over: object) => ({
          id,
          sessionId: "s",
          name: id,
          secretHash: id,
          streamToken: id,
          joinedAt: new Date("2026-12-25T10:00:00Z"),
          lastSeenAt: new Date("2026-12-25T10:05:00Z"),
          ...over,
        });
        yield* db
          .insert(sessionGuests)
          .values([
            guest("g1", { mkControl: true, slot: 2 }),
            guest("g2", { kbControl: true, kickedAt: NOW }),
            guest("g3", { lastSeenAt: null }),
          ]);
        yield* db.insert(achievementFacts).values([
          {
            userId: "u1",
            kind: "guest-minute",
            item: "s:1",
            at: new Date("2026-12-25T10:01:00Z"),
          },
          { userId: "u1", kind: "guests-together", item: "3", at: START },
          { userId: "u1", kind: "guests-together", item: "10", at: START },
        ]);
        return yield* load;
      }),
    );
    expect(facts.guests).toHaveLength(2);
    expect(facts.guests).toContainEqual({
      keyboard: true,
      mouse: true,
      gamepad: true,
      kicked: false,
    });
    expect(facts.guests).toContainEqual({
      keyboard: true,
      mouse: false,
      gamepad: false,
      kicked: true,
    });
    expect(facts.guestMinutes).toEqual([
      { sessionId: "s", at: at("2026-12-25 13:01") },
    ]);
    expect(facts.guestsTogether).toBe(10);
  });

  it("игры: магазин, жанры и дата выхода; первый ли здесь", async () => {
    const epic = EGS_APP_ID_MIN;
    const own = OWN_APP_ID_MIN;
    const seen = (otherAt: string) =>
      run(
        Effect.gen(function* () {
          yield* seedUser("u1");
          yield* seedUser("u2");
          for (const appId of [1, epic, own])
            yield* seedSession(
              { id: `s${appId}`, userId: "u1", appId, createdAt: START },
              { play: ["2026-12-25T10:00:00Z", "2026-12-25T10:30:00Z"] },
            );
          for (const appId of [1, epic, own])
            yield* seedSession(
              { id: `o${appId}`, userId: "u2", appId, createdAt: START },
              { play: [otherAt, "2026-12-26T10:30:00Z"] },
            );
          const db = yield* Db;
          yield* db.insert(gameDetails).values({
            appId: 1,
            fetchedAt: START,
            found: true,
            genres: ["Инди"],
            developers: ["Студия"],
            releaseDate: "3 авг. 2023 г.",
            metacriticScore: 96,
          });
          return yield* load;
        }),
      );
    const facts = await seen("2026-12-26T10:00:00Z");
    expect(facts.games.get(1)).toMatchObject({
      store: "steam",
      genres: ["Инди"],
      developers: ["Студия"],
      metacritic: 96,
      release: { year: 2023 },
    });
    expect(facts.games.get(epic)?.store).toBe("epic");
    expect(facts.games.get(own)?.store).toBe("own");
    expect(facts.pioneer).toBe(true);
    expect((await seen("2026-12-20T10:00:00Z")).pioneer).toBe(false);
  });

  it("аккаунт: Steam, Epic, библиотека, настройки, отзывы, распечатанные", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1", "765");
        yield* seedGames(1, 2);
        const db = yield* Db;
        yield* db
          .insert(userGames)
          .values([1, 2].map((appId) => ({ userId: "u1", appId })));
        yield* db.insert(epicAccounts).values({
          userId: "u1",
          accountId: "a",
          displayName: "a",
          sealed: "x",
          refreshExpiresAt: NOW,
        });
        yield* db
          .insert(userStreamSettings)
          .values({ userId: "u1", value: { quality: "manual" } });
        yield* db.insert(feedback).values([
          {
            id: "f0",
            kind: "survey",
            userId: "u1",
            createdAt: new Date("2026-12-20T00:00:00Z"),
          },
          { id: "f1", kind: "survey", userId: "u1", createdAt: NOW },
          { id: "f2", kind: "bug", userId: "u1", createdAt: NOW },
        ]);
        yield* db.insert(userAchievements).values([
          {
            userId: "u1",
            achievementId: "oops",
            earnedAt: START,
            openedAt: START,
          },
          {
            userId: "u1",
            achievementId: "olivier",
            earnedAt: START,
            openedAt: START,
          },
          { userId: "u1", achievementId: "leet", earnedAt: START },
        ]);
        return yield* load;
      }),
    );
    expect(facts).toMatchObject({
      steamLinked: true,
      epicLinked: true,
      librarySize: 2,
      tunedStream: true,
      surveys: 1,
      bugReports: 1,
      opened: { total: 2, secret: 1, holidays: 1 },
    });
  });

  it("настройки, которые игрок не менял, — не свои", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        const db = yield* Db;
        yield* db.insert(userStreamSettings).values({
          userId: "u1",
          value: { quality: "auto", debug: "short", menuTourSeen: true },
        });
        return yield* load;
      }),
    );
    expect(facts.tunedStream).toBe(false);
  });

  it("тариф: платные дни после старта, остаток часов и остаток на конец сессии", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        const db = yield* Db;
        yield* db.insert(tariffs).values([
          {
            id: "paid",
            name: "Платный",
            priceRub: 500,
            monthlyMinutes: 60,
            maxSessionMinutes: 120,
          },
          { id: "gift", name: "Подарок", priceRub: 0 },
        ]);
        yield* db.insert(tariffGrants).values([
          {
            id: "g0",
            userId: "u1",
            tariffId: "gift",
            startsAt: new Date("2026-12-01T00:00:00Z"),
            endsAt: new Date("2026-12-24T00:00:00Z"),
          },
          {
            id: "g1",
            userId: "u1",
            tariffId: "paid",
            startsAt: new Date("2026-12-24T00:00:00Z"),
          },
        ]);
        yield* seedSession(
          {
            id: "s",
            userId: "u1",
            appId: 1,
            stopRequestedAt: new Date("2026-12-25T10:57:00Z"),
            createdAt: new Date("2026-12-25T10:00:00Z"),
            endedAt: new Date("2026-12-25T10:57:00Z"),
          },
          { play: ["2026-12-25T10:00:00Z", "2026-12-25T10:57:00Z"] },
        );
        return yield* load;
      }),
    );
    expect(facts.paidTariff).toBe(true);
    expect(facts.paidDays).toBe(1);
    expect(facts.minutesLeftMs).toBe(3 * MINUTE);
    expect(facts.maxSessionMinutes).toBe(120);
    expect(facts.sessions[0]).toMatchObject({
      stopRequested: true,
      limitLeftMs: 3 * MINUTE,
    });
  });

  it("остаток на конец сессии известен и после нового запуска", async () => {
    const left = (checkedAt: Date | null) =>
      run(
        Effect.gen(function* () {
          yield* seedUser("u1");
          const db = yield* Db;
          yield* db.insert(tariffs).values({
            id: "t",
            name: "С лимитом",
            priceRub: 0,
            maxSessionMinutes: 60,
          });
          yield* db.insert(tariffGrants).values({
            id: "g",
            userId: "u1",
            tariffId: "t",
            startsAt: START,
          });
          if (checkedAt !== null)
            yield* AchievementRepo.markChecked("u1", checkedAt);
          yield* seedSession(
            {
              id: "s",
              userId: "u1",
              appId: 1,
              stopRequestedAt: new Date("2026-12-26T10:57:00Z"),
              createdAt: new Date("2026-12-26T10:00:00Z"),
              endedAt: new Date("2026-12-26T10:57:00Z"),
            },
            { play: ["2026-12-26T10:00:00Z", "2026-12-26T10:57:00Z"] },
          );
          yield* seedSession({
            id: "next",
            userId: "u1",
            appId: 1,
            state: "queued",
            createdAt: new Date("2026-12-26T10:57:20Z"),
          });
          return (yield* load).sessions.map(({ limitLeftMs }) => limitLeftMs);
        }),
      );
    expect(await left(null)).toEqual([3 * MINUTE, null]);
    expect(await left(new Date("2026-12-26T10:56:40Z"))).toEqual([
      3 * MINUTE,
      null,
    ]);
    // Проверена давно: заново её не считаем.
    expect(await left(new Date("2026-12-26T12:00:00Z"))).toEqual([null, null]);
  });

  it("отметки фактов и замеры последней сессии", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedSession({
          id: "old",
          userId: "u1",
          appId: 1,
          createdAt: START,
        });
        yield* seedSession({
          id: "s",
          userId: "u1",
          appId: 1,
          state: "playing",
          createdAt: new Date("2026-12-26T09:00:00Z"),
        });
        const db = yield* Db;
        const point = (sessionId: string, iso: string, gpuPercent: number) => ({
          sessionId,
          at: new Date(iso),
          lossPercent: 0,
          gpuPercent,
        });
        yield* db
          .insert(sessionStreamPoints)
          .values([
            point("s", "2026-12-26T11:59:55Z", 99),
            point("s", "2026-12-26T11:59:50Z", 98),
            point("s", "2026-12-26T09:10:00Z", 97),
            point("old", "2026-12-26T11:59:00Z", 96),
          ]);
        yield* db.insert(achievementFacts).values([
          { userId: "u1", kind: "untouched", item: "1", at: START },
          { userId: "u1", kind: "dormant", item: "2", at: START },
          { userId: "u1", kind: "trending", item: "3", at: START },
          { userId: "u1", kind: "steam-unlock", item: "1:A", at: START },
          { userId: "u1", kind: "steam-almost", item: "1", at: START },
        ]);
        return yield* load;
      }),
    );
    expect(facts.activeSessionId).toBe("s");
    expect(facts.stream.map(({ gpu }) => gpu)).toEqual([98, 99]);
    expect(facts.untouched).toEqual([{ appId: 1, at: at("2026-12-25 03:00") }]);
    expect(facts.dormant.map(({ appId }) => appId)).toEqual([2]);
    expect(facts.trending.map(({ appId }) => appId)).toEqual([3]);
    expect(facts.unlocks).toEqual([at("2026-12-25 03:00")]);
    expect(facts.steamAlmost).toBe(true);
    expect(facts.steamComplete).toBe(false);
  });

  it("с чего играли, пасхалки, редкое и хорроры", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* AchievementRepo.addFacts(
          (
            [
              ["played-with", "phone"],
              ["played-with", "gamepad"],
              ["play-device", "s:pc"],
              ["play-device", "s:phone"],
              ["play-zone", "Europe/Moscow"],
              ["play-zone", "Europe/Kirov"],
              ["done", "konami"],
              ["rare-unlock", "1:A"],
              ["horror", "7"],
            ] as const
          ).map(([kind, item]) => ({ userId: "u1", kind, item, at: START })),
        );
        return yield* load;
      }),
    );
    expect(facts).toMatchObject({
      playedWith: new Set(["phone", "gamepad"]),
      zoneShifts: new Set([3 * 60 * MINUTE]),
      done: new Set(["konami"]),
      rareUnlock: true,
      bought: false,
      horror: new Set([7]),
    });
    expect(facts.devices).toHaveLength(2);
    expect(facts.devices).toContainEqual({ sessionId: "s", deviceId: "pc" });
  });

  it("куплено — игра из «В тренде», которая потом появилась в библиотеке", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedUser("u2");
        yield* seedGames(1, 2);
        yield* AchievementRepo.addFacts([
          { userId: "u1", kind: "wanted", item: "1", at: START },
          { userId: "u2", kind: "wanted", item: "2", at: START },
        ]);
        const db = yield* Db;
        yield* db.insert(userGames).values([
          { userId: "u1", appId: 2, playtimeMinutes: 0 },
          { userId: "u2", appId: 2, playtimeMinutes: 0 },
        ]);
        return [yield* load, yield* FactsRepo.load("u2", START, NOW)] as const;
      }),
    );
    expect(facts.map(({ bought }) => bought)).toEqual([false, true]);
  });

  it("друг: сессии, где он пробыл пять минут, повторный вход в ту же — одна", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedUser("u2");
        const db = yield* Db;
        const guest = (
          sessionId: string,
          friendKey: string | null,
          minutes: number,
        ) => ({
          id: crypto.randomUUID(),
          sessionId,
          name: "Гость",
          secretHash: "x",
          streamToken: crypto.randomUUID(),
          friendKey,
          joinedAt: START,
          lastSeenAt: new Date(START.getTime() + minutes * MINUTE),
        });
        for (const [id, userId] of [
          ["s1", "u1"],
          ["s2", "u1"],
          ["s3", "u1"],
          ["s4", "u2"],
        ] as const)
          yield* seedSession({ id, userId, appId: 1, createdAt: START });
        yield* db
          .insert(sessionGuests)
          .values([
            guest("s1", "a", 5),
            guest("s1", "a", 9),
            guest("s2", "a", 5),
            guest("s3", "a", 4),
            guest("s4", "a", 9),
            guest("s1", "b", 9),
            guest("s1", null, 9),
            guest("s2", null, 9),
            guest("s3", null, 9),
          ]);
        return yield* load;
      }),
    );
    expect(facts.friendSessions).toBe(2);
  });

  it("подтверждённые ошибки — только сообщения об ошибке", async () => {
    const facts = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        const db = yield* Db;
        const note = (kind: "bug" | "survey", confirmedAt: Date | null) => ({
          id: crypto.randomUUID(),
          kind,
          userId: "u1",
          createdAt: NOW,
          confirmedAt,
        });
        yield* db
          .insert(feedback)
          .values([
            note("bug", NOW),
            note("bug", NOW),
            note("bug", null),
            note("survey", NOW),
          ]);
        return yield* load;
      }),
    );
    expect(facts).toMatchObject({ confirmedBugs: 2, bugReports: 3 });
  });
});
