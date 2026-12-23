import { describe, expect, it } from "bun:test";
import { Db, userAchievements } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { achievementIds } from "@cg/rpc";
import { Effect, Fiber, Layer, Stream } from "effect";
import * as AchievementRepo from "../../src/achievements/AchievementRepo";
import { Achievements } from "../../src/achievements/Achievements";
import { catalog as rules } from "../../src/achievements/catalog";
import type { Rule } from "../../src/achievements/Rule";
import { seedGames, seedSession, seedUser, START } from "./seed";

const catalog: Readonly<Record<string, Rule>> = rules;

const env = Achievements.layer.pipe(
  Layer.provide(Layer.effectDiscard(AchievementRepo.startedAt(START))),
  Layer.provideMerge(DbTest),
);

const run = <A, E>(effect: Effect.Effect<A, E, Db | Achievements>) =>
  Effect.runPromise(effect.pipe(Effect.provide(env)));

const NOW = new Date("2026-12-26T12:00:00Z");
const TZ = "Europe/Moscow";

const played = (id = "s", userId = "u1") =>
  seedSession(
    {
      id,
      userId,
      appId: 1,
      createdAt: new Date("2026-12-26T10:00:00Z"),
      endedAt: new Date("2026-12-26T11:00:00Z"),
    },
    { play: ["2026-12-26T10:05:00Z", "2026-12-26T10:59:00Z"] },
  );

const give = (...ids: ReadonlyArray<string>) =>
  Db.use((db) =>
    db.insert(userAchievements).values(
      ids.map((achievementId) => ({
        userId: "u1",
        achievementId,
        earnedAt: NOW,
      })),
    ),
  );

const failure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect);

describe("выдача", () => {
  it("второй и одновременный проход ничего не выдают заново", async () => {
    const [first, second, rows] = await run(
      Effect.gen(function* () {
        const achievements = yield* Achievements;
        yield* seedUser("u1");
        yield* played();
        const both = yield* Effect.all(
          [achievements.check("u1", NOW), achievements.check("u1", NOW)],
          {
            concurrency: 2,
          },
        );
        const again = yield* achievements.check("u1", NOW);
        return [
          both.flat(),
          again,
          (yield* AchievementRepo.earned("u1")).size,
        ] as const;
      }),
    );
    expect(first).toContain("first-launch");
    expect(new Set(first).size).toBe(first.length);
    expect(second).toEqual([]);
    expect(rows).toBe(first.length);
  });
});

describe("награда не зависит от того, видна ли ачивка сейчас", () => {
  it("«Новосёл»: третий день сыгран в последнюю минуту первой недели", async () => {
    const fresh = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        for (const [index, day] of ["25", "28", "31"].entries())
          yield* seedSession(
            {
              id: `s${index}`,
              userId: "u1",
              appId: 1,
              createdAt: new Date(`2026-12-${day}T20:00:00Z`),
              endedAt: new Date(`2026-12-${day}T20:59:50Z`),
            },
            {
              play: [`2026-12-${day}T20:10:00Z`, `2026-12-${day}T20:59:50Z`],
            },
          );
        return yield* Achievements.use((achievements) =>
          achievements.check("u1", new Date("2026-12-31T21:00:30Z")),
        );
      }),
    );
    expect(fresh).toContain("settler");
  });
});

describe("список", () => {
  const list = (prepare: Effect.Effect<unknown, unknown, Db>) =>
    run(
      Effect.gen(function* () {
        const achievements = yield* Achievements;
        yield* seedUser("u1");
        yield* prepare;
        return (yield* achievements.list("u1", TZ, NOW)).items;
      }),
    );

  it("новичок видит закрытые, а секретные — без id", async () => {
    const items = await list(Effect.void);
    expect(new Set(items.map(({ _tag }) => _tag))).toEqual(
      new Set(["Locked", "Hidden"]),
    );
    // Все секретные, кроме «fuse»: ей нужен тариф с лимитом сессии.
    expect(items.filter(({ _tag }) => _tag === "Hidden").length).toBe(13);
    for (const item of items)
      if (item._tag === "Hidden")
        expect(Object.keys(item).toSorted()).toEqual([
          "_tag",
          "rarity",
          "section",
        ]);
    const answer = JSON.stringify(items);
    for (const [id, rule] of Object.entries(catalog))
      if (rule.secret)
        expect([
          id,
          answer.includes(`"${id}"`),
          answer.includes(rule.name),
        ]).toEqual([id, false, false]);
  });

  it("полученная запечатана: без названия", async () => {
    const item = (await list(played())).find(
      (view) => "id" in view && view.id === "first-launch",
    );
    expect(item).toEqual({
      _tag: "Sealed",
      id: "first-launch",
      section: "first",
      rarity: "common",
    });
  });

  it("порядок — как в списке id", async () => {
    const ids = (await list(Effect.void)).flatMap((view) =>
      "id" in view ? [view.id] : [],
    );
    const order = achievementIds.filter((id) => ids.includes(id));
    expect(ids).toEqual(order);
  });

  it("недоступных нет, но полученная остаётся, даже если стала недоступна", async () => {
    const has = (items: Awaited<ReturnType<typeof list>>, id: string) =>
      items.some((view) => "id" in view && view.id === id);
    expect(has(await list(Effect.void), "both-stores")).toBe(false);
    expect(has(await list(give("both-stores")), "both-stores")).toBe(true);
  });

  it("запоминает пояс игрока", async () => {
    const zone = await run(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* Achievements.use((achievements) =>
          achievements.list("u1", "Asia/Vladivostok", NOW),
        );
        return yield* AchievementRepo.timeZoneOf("u1");
      }),
    );
    expect(zone).toBe("Asia/Vladivostok");
  });

  it("доля — только от двадцати игравших", async () => {
    const share = (players: number) =>
      run(
        Effect.gen(function* () {
          yield* seedUser("u1");
          yield* seedGames(1);
          for (let i = 0; i < players; i++) {
            yield* seedUser(`p${i}`);
            yield* played(`s${i}`, `p${i}`);
          }
          const achievements = yield* Achievements;
          yield* achievements.check("p0", NOW);
          const { items } = yield* achievements.list("u1", TZ, NOW);
          const item = items.find(
            (view) => "id" in view && view.id === "first-launch",
          );
          return item?._tag === "Locked" ? item.share : "нет";
        }),
      );
    expect(await share(19)).toBeNull();
    expect(await share(20)).toBe(5);
  });
});

describe("распечатать", () => {
  it("отдаёт название и дату, второй раз — то же", async () => {
    const [first, second] = await run(
      Effect.gen(function* () {
        const achievements = yield* Achievements;
        yield* seedUser("u1");
        yield* give("first-launch");
        return [
          yield* achievements.open("u1", "first-launch", NOW),
          yield* achievements.open(
            "u1",
            "first-launch",
            new Date("2026-12-27T00:00:00Z"),
          ),
        ];
      }),
    );
    expect(first).toMatchObject({
      _tag: "Opened",
      id: "first-launch",
      secret: false,
      earnedAt: NOW.toISOString(),
    });
    expect(first.name.length).toBeGreaterThan(0);
    expect(second).toEqual(first);
  });

  it("чужая, закрытая, секретная и неизвестная — один и тот же ответ", async () => {
    const errors = await run(
      Effect.gen(function* () {
        const achievements = yield* Achievements;
        yield* seedUser("u1");
        yield* seedUser("u2");
        yield* give("first-launch");
        return yield* Effect.forEach(
          [
            ["u2", "first-launch"],
            ["u1", "marathon"],
            ["u1", "answer-42"],
            ["u1", "нет-такой"],
            ["u1", "constructor"],
          ] as const,
          ([userId, id]) => failure(achievements.open(userId, id, NOW)),
        );
      }),
    );
    expect(new Set(errors.map((error) => JSON.stringify(error))).size).toBe(1);
    expect(errors[0]?._tag).toBe("AchievementNotFound");
  });

  it("десятая открытая сразу даёт «Первый десяток»", async () => {
    const items = await run(
      Effect.gen(function* () {
        const achievements = yield* Achievements;
        yield* seedUser("u1");
        const ids = achievementIds.slice(0, 10);
        yield* give(...ids);
        yield* Effect.forEach(ids, (id) => achievements.open("u1", id, NOW));
        return yield* AchievementRepo.earned("u1");
      }),
    );
    expect(items.has("a10")).toBe(true);
  });
});

describe("поток нераспечатанных", () => {
  it("первое число сразу, дальше — после выдачи и открытия", async () => {
    const values = await run(
      Effect.gen(function* () {
        const achievements = yield* Achievements;
        yield* seedUser("u1");
        yield* seedUser("u2");
        const seen: Array<number> = [];
        const fiber = yield* achievements.watchUnopened("u1", TZ).pipe(
          Stream.tap((value) => Effect.sync(() => void seen.push(value))),
          Stream.take(3),
          Stream.runDrain,
          Effect.forkChild,
        );
        const waitFor = (count: number) =>
          Effect.sleep("10 millis").pipe(
            Effect.repeat({ until: () => seen.length >= count }),
          );
        yield* waitFor(1);
        yield* played();
        yield* played("s2", "u2");
        yield* achievements.check("u2", NOW);
        yield* achievements.check("u1", NOW);
        yield* waitFor(2);
        yield* achievements.open("u1", "first-launch", NOW);
        yield* Fiber.join(fiber);
        return seen;
      }).pipe(Effect.timeout("10 seconds")),
    );
    expect(values[0]).toBe(0);
    expect(values[1]).toBeGreaterThan(0);
    expect(values[2]).toBe(values[1]! - 1);
  });
});
