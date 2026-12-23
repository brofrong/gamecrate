// Граница каждого правила: «получена» и рядом «ещё нет».
import { describe, expect, it } from "bun:test";
import { type AchievementId, achievementIds } from "@cg/rpc";
import { catalog } from "../../src/achievements/catalog";
import type { Facts } from "../../src/achievements/Facts";
import { HOUR, MINUTE } from "../../src/achievements/localTime";
import { at, facts, play, session, steamGame } from "./facts";

const earned = (id: AchievementId, over: Partial<Facts>) =>
  catalog[id].check(facts(over)).earned;
const progress = (id: AchievementId, over: Partial<Facts>) =>
  catalog[id].check(facts(over)).progress;
const available = (id: AchievementId, over: Partial<Facts>) =>
  catalog[id].available?.(facts(over)) ?? true;

/** Таблица «ачивка — факты, при которых она есть — факты, при которых её ещё нет». */
type Case = readonly [AchievementId, Partial<Facts>, Partial<Facts>];

const repeat = <A>(count: number, make: (index: number) => A) =>
  Array.from({ length: count }, (_, index) => make(index));

const plays = (...list: ReadonlyArray<Facts["plays"][number]>) => ({
  plays: list,
});
const hours = (count: number, over: { app?: number; session?: string } = {}) =>
  play("2026-12-01 10:00", count * 60, over);

/** Одна сыгранная сессия `s` и подробности о ней. */
const played = (
  over: Parameters<typeof session>[0],
  minutes = 10,
): Partial<Facts> => ({
  plays: [play("2026-12-23 12:05", minutes, { session: "s" })],
  sessions: [session(over)],
});

const genre = (name: string, minutes: number): Partial<Facts> => ({
  plays: [play("2026-12-23 10:00", minutes)],
  games: new Map([[1, steamGame({ genres: ["Экшены", name] })]]),
});

const stream = (
  seconds: number,
  sample: { loss?: number | null; gpu?: number | null },
  step = 5,
) => ({
  stream: repeat(Math.floor(seconds / step) + 1, (index) => ({
    at: index * step * 1000,
    loss: 0,
    gpu: 50,
    ...sample,
  })),
});

const days = (month: string, from: number, count: number) =>
  plays(
    ...repeat(count, (index) =>
      play(`${month}-${String(from + index).padStart(2, "0")} 12:00`, 5),
    ),
  );

const minutesTogether = (count: number, start = "2026-12-23 20:00") => ({
  guestMinutes: repeat(count, (index) => ({
    sessionId: "s",
    at: at(start) + index * MINUTE,
  })),
});

const guest = { keyboard: false, mouse: false, gamepad: false, kicked: false };
const unlocks = (
  count: number,
  everyMinutes: number,
  start = "2026-12-23 18:00",
) => ({
  unlocks: repeat(count, (index) => at(start) + index * everyMinutes * MINUTE),
});
const devices = (...list: ReadonlyArray<readonly [string, string]>) => ({
  devices: list.map(([sessionId, deviceId]) => ({ sessionId, deviceId })),
});
const opened = (total: number, secret = 0, holidays = 0) => ({
  opened: { total, secret, holidays },
});
const games = (count: number, minutes = 2) =>
  plays(
    ...repeat(count, (index) =>
      play("2026-12-20 10:00", minutes, { app: index + 1 }),
    ),
  );

const cases: ReadonlyArray<Case> = [
  // Первые шаги
  ["first-launch", plays(hours(1 / 60)), plays(hours(0.5 / 60))],
  ["unboxing", plays(hours(0.5), hours(0.5)), plays(hours(0.98))],
  ["steam-link", { steamLinked: true }, {}],
  ["epic-link", { epicLinked: true }, {}],
  [
    "both-stores",
    {
      ...plays(hours(1, { app: 1 }), hours(1, { app: 2 })),
      games: new Map([
        [1, steamGame()],
        [2, steamGame({ store: "epic" })],
      ]),
    },
    {
      ...plays(hours(1, { app: 1 }), hours(1, { app: 2 })),
      games: new Map([
        [1, steamGame()],
        [2, steamGame({ store: "own" })],
      ]),
    },
  ],
  ["tuner", { tunedStream: true }, {}],
  ["librarian", { librarySize: 100 }, { librarySize: 99 }],
  [
    "settler",
    plays(
      play("2026-12-01 10:00", 5),
      play("2026-12-03 10:00", 5),
      play("2026-12-07 10:00", 5),
    ),
    plays(
      play("2026-12-01 10:00", 5),
      play("2026-12-03 10:00", 5),
      play("2026-12-08 10:00", 5),
    ),
  ],
  // Часы в игре
  ["h10", plays(hours(10)), plays(hours(9.9))],
  ["h50", plays(hours(50)), plays(hours(49.9))],
  ["h100", plays(hours(100)), plays(hours(99.9))],
  ["h250", plays(hours(250)), plays(hours(249.9))],
  ["h500", plays(hours(500)), plays(hours(499.9))],
  ["h1000", plays(hours(1000)), plays(hours(999.9))],
  [
    "marathon",
    plays(hours(2, { session: "s" }), hours(3, { session: "s" })),
    plays(hours(3), hours(3)),
  ],
  [
    "snack",
    plays(...repeat(10, () => hours(0.5))),
    plays(...repeat(9, () => hours(0.5)), hours(0.6), hours(0.01)),
  ],
  ["one-more-turn", genre("Стратегии", 181), genre("Стратегии", 180)],
  ["monogamy", plays(hours(50)), plays(hours(49), hours(49, { app: 2 }))],
  ["second-job", plays(hours(100)), plays(hours(99), hours(99, { app: 2 }))],
  [
    "flight",
    plays(play("2026-12-21 10:00", 240), play("2026-12-27 10:00", 240)),
    plays(play("2026-12-20 10:00", 240), play("2026-12-21 10:00", 240)),
  ],
  ["transsib", plays(hours(146)), plays(hours(145.9))],
  [
    "to-the-last-drop",
    { ...plays(hours(1)), minutesLeftMs: 0 },
    { ...plays(hours(1)), minutesLeftMs: 2 * MINUTE },
  ],
  // Время суток и дни
  [
    "night-shift",
    plays(play("2026-12-23 02:30", 31)),
    plays(play("2026-12-23 02:30", 30)),
  ],
  [
    "early-bird",
    plays(play("2026-12-23 05:00", 5)),
    plays(play("2026-12-23 07:00", 5)),
  ],
  [
    "sunrise",
    plays(play("2026-12-22 22:00", 8 * 60)),
    plays(play("2026-12-22 22:00", 8 * 60 - 1)),
  ],
  [
    "lunch",
    plays(play("2026-12-23 13:58", 5)),
    plays(play("2026-12-26 13:00", 5)),
  ],
  [
    "cinderella",
    {
      plays: [play("2026-12-23 23:00", 56, { session: "s" })],
      sessions: [session({ stopRequested: true })],
    },
    {
      plays: [play("2026-12-23 23:00", 54, { session: "s" })],
      sessions: [session({ stopRequested: true })],
    },
  ],
  [
    "leet",
    plays(play("2026-12-23 13:30", 8)),
    plays(play("2026-12-23 13:30", 7)),
  ],
  [
    "friday",
    plays(play("2026-12-25 18:00", 5)),
    plays(play("2026-12-25 17:59", 5)),
  ],
  [
    "monday",
    plays(play("2026-12-21 11:59", 5)),
    plays(play("2026-12-21 12:00", 5)),
  ],
  [
    "weekend",
    plays(play("2026-12-26 10:00", 300), play("2026-12-27 10:00", 300)),
    plays(play("2026-12-27 10:00", 300), play("2027-01-02 10:00", 300)),
  ],
  ["seven-days", days("2026-12", 10, 7), days("2026-12", 10, 6)],
  ["busy-month", days("2026-12", 1, 20), days("2026-12", 1, 19)],
  [
    "anniversary",
    plays(play("2027-10-26 10:00", 5)),
    plays(play("2027-10-25 10:00", 5)),
  ],
  [
    "friday-13",
    plays(play("2026-11-13 10:00", 5)),
    plays(play("2026-12-13 10:00", 5)),
  ],
  [
    "leap-day",
    plays(play("2028-02-29 10:00", 5)),
    plays(play("2027-03-01 10:00", 5)),
  ],
  [
    "four-seasons",
    plays(
      play("2026-12-01 10:00", 5),
      play("2027-03-01 10:00", 5),
      play("2027-06-01 10:00", 5),
      play("2027-09-01 10:00", 5),
    ),
    plays(
      play("2026-12-01 10:00", 5),
      play("2027-02-01 10:00", 5),
      play("2027-06-01 10:00", 5),
      play("2027-09-01 10:00", 5),
    ),
  ],
  // Праздники
  [
    "chimes",
    plays(play("2026-12-31 23:30", 31)),
    plays(play("2026-12-31 23:30", 29)),
  ],
  [
    "olivier",
    plays(play("2027-01-01 15:00", 5)),
    plays(play("2027-01-02 15:00", 5)),
  ],
  ["holidays", days("2027-01", 4, 5), days("2027-01", 5, 5)],
  ...(
    [
      ["true-love", "2027-02-14", "2027-02-15"],
      ["socks", "2027-02-23", "2027-02-22"],
      ["tulip", "2027-03-08", "2027-03-09"],
      ["april-fool", "2027-04-01", "2027-04-02"],
      ["gagarin", "2027-04-12", "2027-04-11"],
      ["may-4", "2027-05-04", "2027-05-05"],
      ["inner-child", "2027-06-01", "2027-06-02"],
      ["gamer-day", "2027-08-29", "2027-08-28"],
      ["september-1", "2027-09-01", "2027-09-02"],
      ["day-256", "2027-09-13", "2027-09-12"],
      ["day-256", "2028-09-12", "2028-09-13"],
      ["snowman", "2026-12-01", "2026-12-02"],
    ] as const
  ).map(([id, yes, no]): Case => [
    id,
    plays(play(`${yes} 12:00`, 5)),
    plays(play(`${no} 12:00`, 5)),
  ]),
  [
    "solstice",
    plays(play("2027-06-22 05:58", 5)),
    plays(play("2027-06-21 21:50", 10)),
  ],
  // Игры и жанры
  ["taster", games(5), games(4)],
  ["collector", games(25), games(24)],
  ["omnivore", games(50), games(49)],
  ["museum", games(100), games(99)],
  [
    "shelf-of-shame",
    {
      ...plays(play("2026-12-23 12:00", 5)),
      untouched: [{ appId: 1, at: at("2026-12-23 11:59") }],
    },
    {
      ...plays(play("2026-12-23 12:00", 0.5)),
      untouched: [{ appId: 1, at: at("2026-12-23 11:59") }],
    },
  ],
  [
    "bulldozer",
    {
      ...games(10),
      untouched: repeat(10, (index) => ({
        appId: index + 1,
        at: at("2026-12-20 09:59"),
      })),
    },
    {
      ...games(10),
      untouched: repeat(9, (index) => ({
        appId: index + 1,
        at: at("2026-12-20 09:59"),
      })),
    },
  ],
  [
    "old-guard",
    {
      ...plays(hours(1)),
      games: new Map([[1, steamGame({ release: { year: 2006, day: null } })]]),
    },
    {
      ...plays(hours(1)),
      games: new Map([[1, steamGame({ release: { year: 2007, day: null } })]]),
    },
  ],
  ...(["2026-12-17", "2026-12-16"] as const)
    .map((released) => ({
      ...plays(play("2026-12-23 12:00", 5)),
      games: new Map([
        [
          1,
          steamGame({
            release: { year: 2026, day: at(`${released} 00:00`) / (24 * HOUR) },
          }),
        ],
      ]),
    }))
    .reduce<ReadonlyArray<Case>>(
      (list, over, index, all) =>
        index === 0 ? [["fresh", over, all[1] ?? {}]] : list,
      [],
    ),
  [
    "palette",
    {
      ...games(5),
      games: new Map([
        [1, steamGame({ genres: ["Экшены", "Инди"] })],
        [2, steamGame({ genres: ["Экшены"] })],
        [3, steamGame({ genres: ["Экшены", "Стратегии"] })],
        [4, steamGame({ genres: ["Симуляторы"] })],
        [5, steamGame({ genres: ["Стратегии", "Спорт"] })],
      ]),
    },
    {
      ...games(5),
      games: new Map([
        [1, steamGame({ genres: ["Экшены", "Инди", "Гонки", "Спорт"] })],
        [2, steamGame({ genres: ["Инди"] })],
        [3, steamGame({ genres: ["Инди"] })],
        [4, steamGame({ genres: ["Стратегии"] })],
        [5, steamGame({ genres: ["Симуляторы", "Ранний доступ"] })],
      ]),
    },
  ],
  ["pedal", genre("Гонки", 600), genre("Гонки", 599)],
  ["d20", genre("Ролевые игры", 1500), genre("Ролевые игры", 1499)],
  ["simulator", genre("Симуляторы", 600), genre("Симуляторы", 599)],
  ["armchair-sport", genre("Спорт", 600), genre("Спорт", 599)],
  [
    "indie",
    {
      ...games(10),
      games: new Map(
        repeat(10, (index) => [index + 1, steamGame({ genres: ["Инди"] })]),
      ),
    },
    {
      ...games(10),
      games: new Map(
        repeat(9, (index) => [index + 1, steamGame({ genres: ["Инди"] })]),
      ),
    },
  ],
  [
    "top-score",
    {
      ...plays(hours(1)),
      games: new Map([[1, steamGame({ metacritic: 90 })]]),
    },
    {
      ...plays(hours(1)),
      games: new Map([[1, steamGame({ metacritic: 89 })]]),
    },
  ],
  [
    "bad-taste",
    {
      ...plays(hours(2)),
      games: new Map([[1, steamGame({ metacritic: 49 })]]),
    },
    {
      ...plays(hours(2)),
      games: new Map([[1, steamGame({ metacritic: 50 })]]),
    },
  ],
  [
    "fan",
    {
      ...games(3),
      games: new Map(
        repeat(3, (index) => [
          index + 1,
          steamGame({ developers: ["Ateliér"] }),
        ]),
      ),
    },
    {
      ...games(3),
      games: new Map(
        repeat(3, (index) => [
          index + 1,
          steamGame({ developers: [index === 0 ? "Другие" : "Ateliér"] }),
        ]),
      ),
    },
  ],
  [
    "carousel",
    games(5),
    plays(
      ...repeat(5, (index) =>
        play(index === 0 ? "2026-12-19 10:00" : "2026-12-20 10:00", 2, {
          app: index + 1,
        }),
      ),
    ),
  ],
  [
    "old-friend",
    {
      ...plays(play("2026-12-23 12:00", 5)),
      dormant: [{ appId: 1, at: at("2026-12-23 11:59") }],
    },
    {
      ...plays(play("2026-12-23 12:00", 5)),
      dormant: [{ appId: 2, at: at("2026-12-23 11:59") }],
    },
  ],
  [
    "trendy",
    {
      ...plays(play("2026-12-23 12:00", 5)),
      trending: [{ appId: 1, at: at("2026-12-23 12:04") }],
    },
    { ...plays(play("2026-12-23 12:00", 5)) },
  ],
  ["pioneer", { pioneer: true }, {}],
  // Достижения внутри игр
  ["got-one", unlocks(1, 1), {}],
  ["magpie", unlocks(50, 1), unlocks(49, 1)],
  ["chest", unlocks(250, 1), unlocks(249, 1)],
  ["combo", unlocks(5, 90), unlocks(5, 91)],
  ["almost", { steamAlmost: true }, {}],
  ["platinum", { steamComplete: true }, {}],
  ["bat", unlocks(1, 1, "2026-12-23 02:00"), unlocks(1, 1, "2026-12-23 05:00")],
  // С друзьями
  [
    "open-door",
    { sessions: [session({ shared: true })] },
    { sessions: [session()] },
  ],
  ["not-alone", { guests: [guest] }, {}],
  ["full-sofa", { guestsTogether: 3 }, { guestsTogether: 2 }],
  ["stadium", { guestsTogether: 10 }, { guestsTogether: 9 }],
  [
    "spare-keyboard",
    { guests: [{ ...guest, keyboard: true }] },
    { guests: [guest] },
  ],
  [
    "take-the-wheel",
    { guests: [{ ...guest, mouse: true }] },
    { guests: [{ ...guest, keyboard: true }] },
  ],
  [
    "split-screen",
    { guests: [{ ...guest, gamepad: true }] },
    { guests: [guest] },
  ],
  ["four-hands", minutesTogether(60), minutesTogether(59)],
  [
    "party-soul",
    { guests: repeat(10, () => guest) },
    { guests: repeat(9, () => guest) },
  ],
  [
    "sleepover",
    minutesTogether(1, "2026-12-23 04:59"),
    minutesTogether(1, "2026-12-23 05:00"),
  ],
  ["bouncer", { guests: [{ ...guest, kicked: true }] }, { guests: [guest] }],
  // Связь и техника
  [
    "phoenix",
    {
      sessions: [
        session({
          marks: [
            { state: "playing", at: 1 },
            { state: "disconnected", at: 2 },
            { state: "playing", at: 3 },
          ],
        }),
      ],
    },
    {
      sessions: [
        session({
          marks: [
            { state: "playing", at: 1 },
            { state: "disconnected", at: 2 },
            { state: "stopping", at: 3 },
            { state: "ended", at: 4 },
          ],
        }),
      ],
    },
  ],
  ["crystal", stream(3600, {}), stream(3595, {})],
  ["grill", stream(600, { gpu: 99 }), stream(600, { gpu: 98.9 })],
  ...([10.1, 9.9] as const)
    .map((minutes) =>
      played({
        marks: [
          { state: "queued", at: 0 },
          { state: "starting", at: minutes * MINUTE },
        ],
      }),
    )
    .reduce<ReadonlyArray<Case>>(
      (list, over, index, all) =>
        index === 0 ? [["patience", over, all[1] ?? {}]] : list,
      [],
    ),
  [
    "toaster",
    played({
      createdAt: at("2026-12-23 12:00"),
      visibleAt: at("2026-12-23 12:00") + 29_000,
    }),
    played({
      createdAt: at("2026-12-23 12:00"),
      visibleAt: at("2026-12-23 12:00") + 30_000,
    }),
  ],
  [
    "mover",
    played({ installedBytes: 100e9 }),
    played({ installedBytes: 99e9 }),
  ],
  // Вместе с нами
  ["bug-jar", { bugReports: 1 }, {}],
  ["critic", { surveys: 1 }, {}],
  ["guestbook", { surveys: 10 }, { surveys: 9 }],
  ["season-ticket", { paidTariff: true }, {}],
  ["regular", { paidDays: 182 }, { paidDays: 181 }],
  // Секреты
  [
    "cold-feet",
    {
      sessions: repeat(3, (i) => session({ id: `c${i}`, stopRequested: true })),
    },
    {
      sessions: repeat(3, (i) =>
        session({ id: `c${i}`, stopRequested: i !== 0 }),
      ),
    },
  ],
  [
    "oops",
    played({ stopRequested: true }, 0.9),
    played({ stopRequested: true }, 1),
  ],
  [
    "asleep",
    { sessions: [session({ idledOut: true })] },
    { sessions: [session()] },
  ],
  ["answer-42", plays(hours(42.9 / 60)), plays(hours(43 / 60))],
  [
    "fuse",
    played({ stopRequested: true, limitLeftMs: 5 * MINUTE }),
    played({ stopRequested: true, limitLeftMs: 6 * MINUTE }),
  ],
  [
    "deja-vu",
    plays(...repeat(10, (i) => play(`2026-12-${10 + i} 10:00`, 2))),
    plays(
      ...repeat(10, (i) =>
        play(`2026-12-${10 + i} 10:00`, 2, { app: i === 4 ? 2 : 1 }),
      ),
    ),
  ],
  [
    "off-and-on",
    plays(
      ...repeat(4, (i) => play(at("2026-12-23 10:00") + i * 10 * MINUTE, 0.5)),
    ),
    plays(
      ...repeat(4, (i) => play(at("2026-12-23 10:00") + i * 11 * MINUTE, 0.5)),
    ),
  ],
  // Второй заход
  [
    "sofa",
    { playedWith: new Set(["gamepad"]) },
    { playedWith: new Set(["browser"]) },
  ],
  [
    "desktop-app",
    { playedWith: new Set(["app"]) },
    { playedWith: new Set(["browser"]) },
  ],
  [
    "phone",
    { playedWith: new Set(["phone"]) },
    { playedWith: new Set(["app"]) },
  ],
  [
    "portal",
    devices(["s", "pc"], ["s", "phone"]),
    devices(["s", "pc"], ["s2", "phone"]),
  ],
  [
    "three-devices",
    devices(["s", "pc"], ["s2", "phone"], ["s3", "tv"]),
    devices(["s", "pc"], ["s2", "phone"], ["s3", "pc"]),
  ],
  [
    "traveller",
    { zoneShifts: new Set([3 * HOUR, 7 * HOUR]) },
    { zoneShifts: new Set([3 * HOUR]) },
  ],
  ["partner", { friendSessions: 5 }, { friendSessions: 4 }],
  ...(
    [
      ["slippers", "guest-visit"],
      ["own-guest", "own-link"],
      ["word-of-mouth", "invited"],
      ["show-off", "month-card"],
      ["konami", "konami"],
      ["knock", "knock"],
      ["lost", "lost"],
      ["patch-reader", "tour"],
    ] as const
  ).map(([id, what]): Case => [
    id,
    { done: new Set([what]) },
    { done: new Set([what === "konami" ? "knock" : "konami"]) },
  ]),
  ["rare-gem", { rareUnlock: true }, {}],
  ["patron", { bought: true }, {}],
  ["entomologist", { confirmedBugs: 5 }, { confirmedBugs: 4 }],
  [
    "pumpkin",
    {
      ...plays(
        play("2027-10-31 11:00", 120, { app: 1 }),
        play("2027-11-01 04:00", 180, { app: 2 }),
      ),
      horror: new Set([1, 2]),
    },
    {
      ...plays(
        play("2027-10-31 11:00", 120, { app: 1 }),
        play("2027-10-31 20:00", 119, { app: 2 }),
        play("2027-10-31 14:00", 180, { app: 3 }),
      ),
      horror: new Set([1, 2]),
    },
  ],
  // Ачивки за ачивки
  ["a10", opened(10), opened(9)],
  ["a50", opened(50), opened(49)],
  ["a100", opened(100), opened(99)],
  ["detective", opened(9, 5), opened(9, 4)],
  ["all-holidays", opened(9, 0, 10), opened(9, 0, 9)],
];

describe("правила ачивок", () => {
  it.each(cases)("%s", (id, yes, no) => {
    expect([id, earned(id, yes), earned(id, no)]).toEqual([id, true, false]);
  });

  it("граница проверена у каждой ачивки", () => {
    const tested = new Set(cases.map(([id]) => id));
    expect(achievementIds.filter((id) => !tested.has(id))).toEqual([]);
  });

  it("пустой игрок не получает ничего", () => {
    expect(achievementIds.filter((id) => earned(id, {}))).toEqual([]);
  });

  it("в текстах нет имени витрины: раздел один на всех партнёров", () => {
    for (const id of achievementIds)
      expect(`${catalog[id].name} ${catalog[id].how}`).not.toMatch(
        /gamecrate/i,
      );
  });
});

describe("тонкости правил", () => {
  it("идущая сессия ещё не «перекус» и не «42 минуты»", () => {
    const running = {
      plays: [play("2026-12-23 12:00", 42, { session: "s" })],
      activeSessionId: "s",
    };
    expect(earned("answer-42", running)).toBe(false);
    expect(
      progress("snack", { ...running, plays: [play(0, 10, { session: "s" })] })
        ?.value,
    ).toBe(0);
  });

  it("«Золушка» ждёт, что вышел сам игрок, и считает минуты после полуночи", () => {
    const late = (over: Parameters<typeof session>[0]) => ({
      plays: [play("2026-12-23 23:00", 64, { session: "s" })],
      sessions: [session(over)],
    });
    expect(earned("cinderella", late({ quit: true }))).toBe(true);
    expect(earned("cinderella", late({}))).toBe(false);
    expect(earned("cinderella", late({ quit: true, ended: false }))).toBe(
      false,
    );
  });

  it("«Передумал»: сыгранная сессия прерывает ряд", () => {
    expect(
      earned("cold-feet", {
        plays: [play("2026-12-23 12:00", 0.5, { session: "c1" })],
        sessions: repeat(3, (i) =>
          session({ id: `c${i}`, stopRequested: true }),
        ),
      }),
    ).toBe(false);
  });

  it("«Передумал»: запуск после трёх отмен награду не отбирает", () => {
    expect(
      earned("cold-feet", {
        plays: [play("2026-12-23 12:00", 0.5, { session: "c3" })],
        sessions: repeat(4, (i) =>
          session({ id: `c${i}`, stopRequested: i !== 3 }),
        ),
      }),
    ).toBe(true);
  });

  it("«Палитра»: одна игра с пятью жанрами и метки магазина — не пять жанров", () => {
    const palette = (...genres: ReadonlyArray<ReadonlyArray<string>>) =>
      progress("palette", {
        ...games(genres.length),
        games: new Map(
          genres.map((list, index) => [index + 1, steamGame({ genres: list })]),
        ),
      })?.value;
    expect(
      palette([
        "Экшены",
        "Инди",
        "Гонки",
        "Спорт",
        "Ролевые игры",
        "Казуальные игры",
      ]),
    ).toBe(1);
    expect(palette(["Ранний доступ"], ["Бесплатные"], ["Инди"])).toBe(1);
  });

  it("разрыв в замерах длиннее 15 секунд прерывает «Чистый канал»", () => {
    const half = stream(1800, {}).stream;
    const shifted = half.map((sample) => ({
      ...sample,
      at: sample.at + 1800_000 + 16_000,
    }));
    expect(earned("crystal", { stream: [...half, ...shifted] })).toBe(false);
    expect(earned("crystal", stream(3600, { loss: null }))).toBe(false);
  });

  it("прогресс недели, выходных, месяца и ряда — про текущие, а не про лучшие", () => {
    const now = at("2026-12-23 23:00");
    const old = play("2026-12-07 10:00", 300);
    expect(
      progress("flight", { now, plays: [old, play("2026-12-22 10:00", 60)] }),
    ).toEqual({
      value: 60,
      target: 480,
      unit: "minutes",
    });
    expect(
      progress("seven-days", { now, ...days("2026-12", 10, 3) })?.value,
    ).toBe(0);
    expect(
      progress("seven-days", { now, ...days("2026-12", 20, 3) })?.value,
    ).toBe(3);
    expect(
      progress("busy-month", { now, ...days("2026-11", 10, 9) })?.value,
    ).toBe(0);
  });

  it("прогресс не обгоняет цель", () => {
    expect(progress("h10", plays(hours(12)))).toEqual({
      value: 600,
      target: 600,
      unit: "minutes",
    });
  });

  it("«Тройник», «Напарник» и «Энтомолог» показывают, сколько осталось", () => {
    expect(
      progress("three-devices", devices(["s", "pc"], ["s2", "phone"])),
    ).toEqual({ value: 2, target: 3, unit: "count" });
    expect(progress("partner", { friendSessions: 3 })?.value).toBe(3);
    expect(progress("entomologist", { confirmedBugs: 1 })?.target).toBe(5);
  });

  it("«Тыквенный час» одного года с другим не складывает", () => {
    expect(
      earned("pumpkin", {
        ...plays(play("2027-10-31 20:00", 100), play("2028-10-31 20:00", 100)),
        horror: new Set([1]),
      }),
    ).toBe(false);
  });

  it("прячет то, что игрок получить не может", () => {
    expect(available("rare-gem", {})).toBe(false);
    expect(available("patron", {})).toBe(false);
    expect(available("patron", { steamLinked: true })).toBe(true);
    expect(available("epic-link", { epicEnabled: false })).toBe(false);
    expect(available("both-stores", { epicEnabled: false })).toBe(false);
    expect(available("season-ticket", {})).toBe(false);
    expect(available("regular", {})).toBe(false);
    expect(available("to-the-last-drop", {})).toBe(false);
    expect(available("to-the-last-drop", { minutesLeftMs: 5 })).toBe(true);
    expect(available("fuse", { maxSessionMinutes: 60 })).toBe(true);
    expect(available("fuse", {})).toBe(false);
    expect(available("marathon", { maxSessionMinutes: 299 })).toBe(false);
    expect(available("marathon", { maxSessionMinutes: 300 })).toBe(true);
    expect(available("magpie", {})).toBe(false);
    expect(available("magpie", { steamLinked: true })).toBe(true);
    expect(available("settler", {})).toBe(true);
    expect(
      available("settler", {
        now: at("2026-12-08 00:00"),
        ...plays(play("2026-12-01 10:00", 5)),
      }),
    ).toBe(false);
    expect(
      available("settler", {
        now: at("2026-12-07 23:00"),
        ...plays(play("2026-12-01 10:00", 5)),
      }),
    ).toBe(true);
  });
});
