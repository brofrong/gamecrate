import { describe, expect, it } from "bun:test";
import {
  Db,
  gamestoreApps,
  games,
  installJobs,
  minuteCredits,
  playSegments,
  sessionGuests,
  sessionStageMarks,
  sessions,
  settings,
  tariffGrants,
  tariffs,
  user,
  userStreamSettings,
  workers,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  type AgentReport,
  type RunningSession,
  type SteamLoginSeed,
  accessDeniedReason,
  defaultSessionSettings,
  epicSessionLoginReason,
  sessionSettingsKey,
  STREAM_ACCESS_CAPABILITY,
} from "@cg/rpc";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Effect, Layer, Logger, Redacted, References } from "effect";
import { AgentHub, type AgentHubEvent } from "../../src/agents/AgentHub";
import { failReasons } from "../../src/lifecycle";
import * as Scheduler from "../../src/scheduler/Scheduler";
import * as SessionRepo from "../../src/sessions/SessionRepo";
import {
  RECONCILE_GRACE_MS,
  SessionRunner,
  lostOnRestartReason,
} from "../../src/sessions/SessionRunner";
import * as StreamAccess from "../../src/sessions/StreamAccess";
import { SteamLoginSeeds } from "../../src/steamLogin/SteamLoginSeeds";
import { sentToken } from "../seedKey";
import {
  at,
  connectWorker,
  type FakeHub,
  insertSession,
  like,
  makeFakeHub,
  run,
  seedUsers,
} from "../support";

/** Открытый (или закрытый) отрезок сессии напрямую в БД. */
const insertSegment = (values: {
  sessionId: string;
  userId: string;
  startedAt: Date;
  endedAt: Date;
  billable?: boolean;
  open?: boolean;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .insert(playSegments)
      .values({ appId: 570, billable: true, open: true, ...values });
  });

/** Браузер на месте: свежие `clientSeenAt`/`lastInputAt` у сессий. */
const clientAlive = (ids: ReadonlyArray<string>, now: Date) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(sessions)
      .set({ clientSeenAt: now, lastInputAt: now })
      .where(inArray(sessions.id, [...ids]));
  });

const sessionRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(sessions).where(eq(sessions.id, id));
    if (row === undefined) return yield* Effect.die(`no session ${id}`);
    return row;
  });

/** Отметки этапов запуска сессии (`session_stage_marks`), по этапу. */
const stageMarksOf = (sessionId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(sessionStageMarks)
      .where(eq(sessionStageMarks.sessionId, sessionId));
  });

const segmentsOf = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(playSegments)
      .where(eq(playSegments.sessionId, id))
      .orderBy(asc(playSegments.id));
  });

const report = (workerId: string, agentReport: AgentReport): AgentHubEvent => ({
  _tag: "Report",
  workerId,
  report: agentReport,
});

const connected = (
  workerId: string,
  running: ReadonlyArray<RunningSession>,
  opts: { readonly capabilities?: ReadonlyArray<string> } = {},
): AgentHubEvent => ({
  _tag: "Connected",
  workerId,
  publicIp: "203.0.113.7",
  slots: 2,
  udpPortBase: 59000,
  roles: ["worker"],
  running,
  installs: [],
  ...(opts.capabilities !== undefined && { capabilities: opts.capabilities }),
});

describe("scheduler", () => {
  it("queued session gets lowest free slot and StartSession with udpPort 59000+slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u-busy", "u1", "u2");
        // Первый по id воркер — w-a: слот 0 занят, свободен 1.
        yield* connectWorker(fake, "w-b", 1);
        yield* connectWorker(fake, "w-a", 2);
        yield* insertSession({
          id: "s-busy",
          userId: "u-busy",
          state: "playing",
          workerId: "w-a",
          slot: 0,
        });
        yield* insertSession({
          id: "s2",
          userId: "u2",
          createdAt: at(t0, -5),
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          createdAt: at(t0, -10),
        });

        yield* Scheduler.tick(t0);

        const s1 = yield* sessionRow("s1");
        like(s1, {
          state: "starting",
          workerId: "w-a",
          slot: 1,
          stateSince: t0,
          agentSeenAt: t0,
        });
        // w-a заполнен — следующая по очереди сессия уходит на w-b.
        const s2 = yield* sessionRow("s2");
        like(s2, {
          state: "starting",
          workerId: "w-b",
          slot: 0,
        });

        expect(fake.sent).toEqual([
          {
            workerId: "w-a",
            command: {
              _tag: "StartSession",
              sessionId: "s1",
              userId: "u1",
              appId: 570,
              slot: 1,
              udpPort: 59001,
              profile: null,
              steamLogin: null,
              display: { width: 1920, height: 1080 },
              maxBitrateMbps: 40,
            },
          },
          {
            workerId: "w-b",
            command: {
              _tag: "StartSession",
              sessionId: "s2",
              userId: "u2",
              appId: 570,
              slot: 0,
              udpPort: 59000,
              profile: null,
              steamLogin: null,
              display: { width: 1920, height: 1080 },
              maxBitrateMbps: 40,
            },
          },
        ]);
      }),
    ));

  it("no connected worker keeps session queued", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u1");
        // Строка воркера есть, агент не подключён.
        yield* db
          .insert(workers)
          .values({ id: "w-offline", publicIp: "203.0.113.7", slots: 1 });
        // Агент в хабе, но строки `workers` ещё нет (upsert в пути).
        fake.infos.set("w-unannounced", {
          workerId: "w-unannounced",
          publicIp: "203.0.113.7",
          slots: 1,
          udpPortBase: 59000,
          roles: ["worker"],
        });
        yield* insertSession({ id: "s1", userId: "u1" });

        yield* Scheduler.tick(t0);
        expect((yield* sessionRow("s1")).state).toBe("queued");
        expect(fake.sent).toEqual([]);

        // Подключён, но команда не ушла (соединение оборвалось) — тоже в очереди.
        yield* connectWorker(fake, "w-flaky", 1);
        fake.state.dropSends = true;
        yield* Scheduler.tick(at(t0, 2));
        const row = yield* sessionRow("s1");
        like(row, {
          state: "queued",
          workerId: null,
          slot: null,
        });

        fake.state.dropSends = false;
        yield* Scheduler.tick(at(t0, 4));
        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w-flaky",
          slot: 0,
        });
      }),
    ));

  it("full worker keeps session queued until a slot frees", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const db = yield* Db;
        yield* seedUsers("u-busy", "u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s-busy",
          userId: "u-busy",
          state: "playing",
          workerId: "w1",
          slot: 0,
        });
        yield* insertSession({ id: "s1", userId: "u1" });

        yield* Scheduler.tick(t0);
        expect((yield* sessionRow("s1")).state).toBe("queued");
        expect(fake.sent).toEqual([]);

        // Контейнер и правда остановился: слот выпущен, а не просто `ended`.
        yield* db
          .update(sessions)
          .set({ state: "ended", slotReleasedAt: at(t0, 2) })
          .where(eq(sessions.id, "s-busy"));
        yield* Scheduler.tick(at(t0, 2));
        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w1",
          slot: 0,
        });
        expect(fake.sent.map((s) => s.command._tag)).toEqual(["StartSession"]);
      }),
    ));

  it("StartSession carries the pending Steam login", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const seeds = yield* SteamLoginSeeds;
        const seed: SteamLoginSeed = {
          accountName: Redacted.make("steamuser"),
          steamId: "76561198000000000",
          refreshToken: Redacted.make("refresh-token"),
        };
        yield* seedUsers("u1", "u2");
        yield* seeds.put("u1", seed);
        // С входом уходит его метка: по ней конец сессии уберёт именно его.
        const putAt = (yield* seeds.get("u1"))?.putAt;
        expect(putAt).toBeString();
        yield* connectWorker(fake, "w1", 2);
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });
        yield* insertSession({ id: "s2", userId: "u2", createdAt: at(t0, -4) });

        yield* Scheduler.tick(t0);

        const starts = fake.sent.filter(
          (s) => s.command._tag === "StartSession",
        );
        expect(starts.map((s) => s.command)).toEqual([
          {
            _tag: "StartSession",
            sessionId: "s1",
            userId: "u1",
            appId: 570,
            slot: 0,
            udpPort: 59000,
            profile: null,
            steamLogin: { ...seed, putAt },
            display: { width: 1920, height: 1080 },
            maxBitrateMbps: 40,
          },
          {
            _tag: "StartSession",
            sessionId: "s2",
            userId: "u2",
            appId: 570,
            slot: 1,
            udpPort: 59001,
            profile: null,
            steamLogin: null,
            display: { width: 1920, height: 1080 },
            maxBitrateMbps: 40,
          },
        ]);
        expect(sentToken(starts[0]?.command)).toBe("refresh-token");
      }),
    ));

  it("queued session of a blocked user fails with Доступ закрыт", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1", "u2", "u3");
        yield* connectWorker(fake, "w1", 2);
        // api проверил блокировку раньше, админ заблокировал до размещения.
        yield* db
          .update(user)
          .set({ blockedAt: at(t0, -1) })
          .where(inArray(user.id, ["u1", "u3"]));
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });
        // Игры 730 нет в библиотеке — без блокировки сессия ушла бы в установку.
        yield* db
          .insert(games)
          .values({ appId: 730, name: "Counter-Strike" })
          .onConflictDoNothing();
        yield* db.insert(sessions).values({
          id: "s3",
          userId: "u3",
          appId: 730,
          createdAt: at(t0, -4),
        });
        yield* insertSession({ id: "s2", userId: "u2", createdAt: at(t0, -3) });

        yield* Scheduler.tick(t0);

        for (const id of ["s1", "s3"])
          like(yield* sessionRow(id), {
            state: "failed",
            failReason: accessDeniedReason,
            workerId: null,
            slot: null,
            installJobId: null,
            endedAt: t0,
          });
        expect(yield* db.select().from(installJobs)).toEqual([]);
        // Незаблокированный пользователь размещается как обычно.
        expect(
          fake.sent.map((s) =>
            s.command._tag === "StartSession" ? s.command.sessionId : "",
          ),
        ).toEqual(["s2"]);
      }),
    ));

  it("StartSession carries the reset and drops older seed", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const t0 = new Date();
        const seeds = yield* SteamLoginSeeds;
        const seed = (token: string): SteamLoginSeed => ({
          accountName: Redacted.make("steamuser"),
          steamId: "76561198000000000",
          refreshToken: Redacted.make(token),
        });
        yield* seedUsers("u-old", "u-new", "u-none");
        yield* connectWorker(fake, "w1", 3);
        // Вход положен сейчас (часы процесса); у u-old сброс позже — вход
        // устарел, у u-new сброс раньше — вход положен после сброса.
        yield* seeds.put("u-old", seed("old"));
        const fresh = seed("fresh");
        yield* seeds.put("u-new", fresh);
        const none = seed("none");
        yield* seeds.put("u-none", none);
        const resetOld = new Date(Date.now() + 60_000);
        const resetNew = new Date(Date.now() - 60_000);
        yield* db
          .update(user)
          .set({ steamLoginResetAt: resetOld })
          .where(eq(user.id, "u-old"));
        yield* db
          .update(user)
          .set({ steamLoginResetAt: resetNew })
          .where(eq(user.id, "u-new"));
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          createdAt: at(t0, -5),
        });
        yield* insertSession({
          id: "s-new",
          userId: "u-new",
          createdAt: at(t0, -4),
        });
        yield* insertSession({
          id: "s-none",
          userId: "u-none",
          createdAt: at(t0, -3),
        });

        yield* Scheduler.tick(t0);

        expect(fake.sent.map((s) => s.command)).toEqual([
          {
            _tag: "StartSession",
            sessionId: "s-old",
            userId: "u-old",
            appId: 570,
            slot: 0,
            udpPort: 59000,
            profile: null,
            steamLogin: null,
            display: { width: 1920, height: 1080 },
            maxBitrateMbps: 40,
            steamLoginResetAt: resetOld.toISOString(),
          },
          {
            _tag: "StartSession",
            sessionId: "s-new",
            userId: "u-new",
            appId: 570,
            slot: 1,
            udpPort: 59001,
            profile: null,
            steamLogin: { ...fresh, putAt: expect.any(String) },
            display: { width: 1920, height: 1080 },
            maxBitrateMbps: 40,
            steamLoginResetAt: resetNew.toISOString(),
          },
          {
            _tag: "StartSession",
            sessionId: "s-none",
            userId: "u-none",
            appId: 570,
            slot: 2,
            udpPort: 59002,
            profile: null,
            steamLogin: { ...none, putAt: expect.any(String) },
            display: { width: 1920, height: 1080 },
            maxBitrateMbps: 40,
          },
        ]);
        // Без пометки ключа нет вовсе (а не `undefined`).
        expect("steamLoginResetAt" in (fake.sent[2]?.command ?? {})).toBe(
          false,
        );
        expect(fake.sent.map((s) => sentToken(s.command))).toEqual([
          null,
          "fresh",
          "none",
        ]);
        // Устаревший вход убран из памяти, а не просто не отправлен.
        expect(yield* seeds.get("u-old")).toBeNull();
      }),
    ));

  it("draining worker gets no new sessions, undrain places the queued one", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w-a", 1);
        yield* db
          .update(workers)
          .set({ draining: true })
          .where(eq(workers.id, "w-a"));
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);
        expect((yield* sessionRow("s1")).state).toBe("queued");
        expect(fake.sent).toEqual([]);

        yield* db
          .update(workers)
          .set({ draining: false })
          .where(eq(workers.id, "w-a"));
        yield* Scheduler.tick(t0);
        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w-a",
          slot: 0,
        });
      }),
    ));

  it("queued session of a deleting game is neither placed nor sent to install; after the row is deleted it starts an install", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w-a", 1, {
          roles: ["worker", "gamestore"],
        });
        // Админ удаляет игру с w-a: строка библиотеки остаётся до итога агента.
        yield* db
          .update(gamestoreApps)
          .set({ deletingAt: t0 })
          .where(
            and(
              eq(gamestoreApps.workerId, "w-a"),
              eq(gamestoreApps.appId, 570),
            ),
          );
        yield* insertSession({ id: "s1", userId: "u1", createdAt: at(t0, -5) });

        yield* Scheduler.tick(t0);
        like(yield* sessionRow("s1"), {
          state: "queued",
          workerId: null,
          installJobId: null,
        });
        expect(fake.sent).toEqual([]);
        expect(yield* db.select().from(installJobs)).toEqual([]);

        // Агент удалил игру — сессия ставит её на w-a заново обычной установкой.
        yield* db
          .delete(gamestoreApps)
          .where(
            and(
              eq(gamestoreApps.workerId, "w-a"),
              eq(gamestoreApps.appId, 570),
            ),
          );
        yield* Scheduler.tick(at(t0, 2));
        const [job] = yield* db.select().from(installJobs);
        like(job, {
          appId: 570,
          userId: "u1",
          state: "queued",
          workerId: "w-a",
        });
        like(yield* sessionRow("s1"), {
          state: "installing",
          installJobId: job?.id ?? "",
        });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("StartSession carries the stored display size", () =>
    run((fake) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1", "u2", "u3");
        yield* connectWorker(fake, "w1", 10);
        const displayOf = (sessionId: string) => {
          const command = fake.sent.find(
            (s) =>
              s.command._tag === "StartSession" &&
              s.command.sessionId === sessionId,
          )?.command;
          return command?._tag === "StartSession" ? command.display : undefined;
        };

        // Ручной режим, 720p — размер этого разрешения.
        yield* db.insert(userStreamSettings).values({
          userId: "u1",
          value: {
            quality: "manual",
            bitrateMbps: 10,
            resolution: "720p",
            debug: "off",
            menuTourSeen: true,
          },
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          createdAt: at(t0, -40),
        });
        yield* Scheduler.tick(t0);
        expect(displayOf("s1")).toEqual({ width: 1280, height: 720 });

        // Авто — `resolution` не используется, размер по умолчанию (`s1` уже
        // кончилась — у пользователя не может быть двух активных сессий).
        yield* db
          .update(sessions)
          .set({ state: "ended" })
          .where(eq(sessions.id, "s1"));
        yield* db
          .update(userStreamSettings)
          .set({
            value: {
              quality: "auto",
              bitrateMbps: 20,
              resolution: "1440p",
              debug: "off",
              menuTourSeen: true,
            },
          })
          .where(eq(userStreamSettings.userId, "u1"));
        yield* insertSession({
          id: "s2",
          userId: "u1",
          createdAt: at(t0, -30),
        });
        yield* Scheduler.tick(at(t0, 2));
        expect(displayOf("s2")).toEqual({ width: 1920, height: 1080 });

        // Строки настроек нет — размер по умолчанию.
        yield* insertSession({
          id: "s3",
          userId: "u2",
          createdAt: at(t0, -20),
        });
        yield* Scheduler.tick(at(t0, 4));
        expect(displayOf("s3")).toEqual({ width: 1920, height: 1080 });

        // Битое значение (не объект) — размер по умолчанию.
        yield* db
          .insert(userStreamSettings)
          .values({ userId: "u3", value: "garbage" });
        yield* insertSession({
          id: "s4",
          userId: "u3",
          createdAt: at(t0, -10),
        });
        yield* Scheduler.tick(at(t0, 6));
        expect(displayOf("s4")).toEqual({ width: 1920, height: 1080 });
      }),
    ));
});

describe("session runner", () => {
  it("GameState with endReason epicLogin ends the session with the Epic login reason", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: true }),
          at(t0, 5),
        );
        // Лаунчер EGS не вошёл в Epic (cg-egs-launch вышел с кодом 3).
        yield* runner.handle(
          report("w1", {
            _tag: "GameState",
            sessionId: "s1",
            running: false,
            end: "error",
            endReason: "epicLogin",
          }),
          at(t0, 8),
        );
        like(yield* sessionRow("s1"), {
          state: "stopping",
          failReason: epicSessionLoginReason,
        });
        yield* runner.handle(
          report("w1", {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: false,
            profileSaved: true,
          }),
          at(t0, 10),
        );
        // Причина переживает остановку контейнера — сайт покажет её игроку.
        like(yield* sessionRow("s1"), {
          state: "ended",
          failReason: epicSessionLoginReason,
        });
      }),
    ));

  it("GameState running opens billable segment, heartbeat extends it", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl: "http://cg-session-s1:8080",
          }),
          at(t0, 5),
        );
        // Игра ещё не запущена: running=false в starting ничего не меняет.
        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: false }),
          at(t0, 6),
        );
        like(yield* sessionRow("s1"), {
          state: "starting",
          streamUrl: "http://cg-session-s1:8080",
        });
        expect(yield* segmentsOf("s1")).toEqual([]);

        // Отчёт чужого воркера о сессии игнорируется.
        yield* runner.handle(
          report("w-other", {
            _tag: "GameState",
            sessionId: "s1",
            running: true,
          }),
          at(t0, 8),
        );
        expect((yield* sessionRow("s1")).state).toBe("starting");

        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: true }),
          at(t0, 10),
        );
        like(yield* sessionRow("s1"), {
          state: "playing",
          stateSince: at(t0, 10),
        });
        like(yield* segmentsOf("s1"), [
          {
            startedAt: at(t0, 10),
            endedAt: at(t0, 10),
            billable: true,
            open: true,
            userId: "u1",
            appId: 570,
          },
        ]);

        // Повторный running=true — без изменений.
        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: true }),
          at(t0, 12),
        );
        expect(yield* segmentsOf("s1")).toHaveLength(1);
        expect((yield* sessionRow("s1")).stateSince).toEqual(at(t0, 10));

        yield* runner.handle(
          report("w1", { _tag: "Heartbeat", sessionIds: ["s1"] }),
          at(t0, 40),
        );
        expect((yield* sessionRow("s1")).agentSeenAt).toEqual(at(t0, 40));
        like(yield* segmentsOf("s1"), [
          { startedAt: at(t0, 10), endedAt: at(t0, 40), open: true },
        ]);

        // Игра закрылась: stopping, отрезок закрыт на моменте выхода.
        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: false }),
          at(t0, 50),
        );
        expect((yield* sessionRow("s1")).state).toBe("stopping");
        like(yield* segmentsOf("s1"), [
          { startedAt: at(t0, 10), endedAt: at(t0, 50), open: false },
        ]);

        yield* runner.handle(
          report("w1", {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: false,
          }),
          at(t0, 70),
        );
        like(yield* sessionRow("s1"), {
          state: "ended",
          endedAt: at(t0, 70),
        });
      }),
    ));

  it("Stopped with profileSaved false logs a warning with session and user", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        yield* connectWorker(fake, "w1", 2);
        for (const id of ["s1", "s2"])
          yield* insertSession({
            id,
            userId: id === "s1" ? "u1" : "u2",
            state: "stopping",
            workerId: "w1",
            slot: id === "s1" ? 0 : 1,
            stateSince: t0,
          });
        const logged: Array<{ level: string; message: unknown }> = [];
        const capture = Logger.make(({ logLevel, message }) => {
          logged.push({ level: logLevel, message });
        });
        const stopped = (sessionId: string, profileSaved: boolean) =>
          runner
            .handle(
              report("w1", {
                _tag: "Stopped",
                sessionId,
                cloudSynced: true,
                profileSaved,
              }),
              at(t0, 5),
            )
            .pipe(
              Effect.provide(Logger.layer([capture])),
              Effect.provideService(References.MinimumLogLevel, "Warn"),
            );
        yield* stopped("s1", true);
        expect(logged).toEqual([]);
        yield* stopped("s2", false);
        expect(logged).toEqual([
          {
            level: "Warn",
            message: [
              "Session profile not saved (profile-unsaved on the agent)",
              { sessionId: "s2", userId: "u2", workerId: "w1" },
            ],
          },
        ]);
        // Сессия при этом штатно завершается.
        like(yield* sessionRow("s2"), { state: "ended" });
      }),
    ));

  it("lost agent fails session and closes segment at last heartbeat", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: true }),
          t0,
        );
        yield* runner.handle(
          report("w1", { _tag: "Heartbeat", sessionIds: ["s1"] }),
          at(t0, 10),
        );

        // Сокет оборвался: одно `Disconnected` сессию не валит.
        fake.infos.delete("w1");
        yield* runner.handle(
          { _tag: "Disconnected", workerId: "w1" },
          at(t0, 11),
        );
        // Браузер всё время на месте.
        const client = (seconds: number) =>
          db
            .update(sessions)
            .set({
              clientSeenAt: at(t0, seconds),
              lastInputAt: at(t0, seconds),
            })
            .where(eq(sessions.id, "s1"));

        yield* client(60);
        yield* runner.tick(at(t0, 65));
        expect((yield* sessionRow("s1")).state).toBe("playing");

        yield* client(100);
        yield* runner.tick(at(t0, 101));
        like(yield* sessionRow("s1"), {
          state: "failed",
          failReason: failReasons.agentLost,
          endedAt: at(t0, 101),
        });
        like(yield* segmentsOf("s1"), [
          { startedAt: t0, endedAt: at(t0, 10), billable: true, open: false },
        ]);
        // Агента нет — команд не было.
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("tick applies settings changed in db", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);

        expect(yield* SessionRepo.loadSettings()).toEqual(
          defaultSessionSettings,
        );
        yield* db.insert(settings).values({
          key: sessionSettingsKey,
          value: { idleWarningMinutes: 0 },
        });
        expect(yield* SessionRepo.loadSettings()).toEqual(
          defaultSessionSettings,
        );

        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          lastInputAt: t0,
        });
        const live = (seconds: number) =>
          db
            .update(sessions)
            .set({
              clientSeenAt: at(t0, seconds),
              agentSeenAt: at(t0, seconds),
            })
            .where(eq(sessions.id, "s1"));

        // 3 минуты простоя при N = 15 — ещё играем.
        yield* live(180);
        yield* runner.tick(at(t0, 180));
        expect((yield* sessionRow("s1")).state).toBe("playing");

        const changed = { ...defaultSessionSettings, idleWarningMinutes: 2 };
        yield* db
          .update(settings)
          .set({ value: changed })
          .where(eq(settings.key, sessionSettingsKey));
        expect(yield* SessionRepo.loadSettings()).toEqual(changed);

        yield* live(185);
        yield* runner.tick(at(t0, 185));
        like(yield* sessionRow("s1"), {
          state: "idle_warning",
          stateSince: at(t0, 185),
        });
      }),
    ));

  it("MVP-2 settings row without installTimeoutMinutes keeps its timers", () =>
    run(() =>
      Effect.gen(function* () {
        const db = yield* Db;
        const mvp2 = {
          idleWarningMinutes: 30,
          idleGraceMinutes: 5,
          disconnectGraceMinutes: 10,
          startTimeoutMinutes: 20,
        };
        yield* db
          .insert(settings)
          .values({ key: sessionSettingsKey, value: mvp2 });
        expect(yield* SessionRepo.loadSettings()).toEqual({
          ...mvp2,
          installTimeoutMinutes: defaultSessionSettings.installTimeoutMinutes,
          steamLoginTimeoutSeconds:
            defaultSessionSettings.steamLoginTimeoutSeconds,
          startDialogCeilingMinutes:
            defaultSessionSettings.startDialogCeilingMinutes,
        });
      }),
    ));

  it("agent reconnect without a known session fails it", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2", "u3", "u4");
        yield* connectWorker(fake, "w1", 3);
        yield* connectWorker(fake, "w2", 1);
        const playing = (
          id: string,
          userId: string,
          workerId: string,
          slot: number,
        ) =>
          insertSession({
            id,
            userId,
            state: "starting",
            workerId,
            slot,
            stateSince: at(t0, -60),
            agentSeenAt: at(t0, -60),
          }).pipe(
            Effect.andThen(
              runner.handle(
                report(workerId, {
                  _tag: "GameState",
                  sessionId: id,
                  running: true,
                }),
                at(t0, -30),
              ),
            ),
          );
        yield* playing("s-known", "u1", "w1", 0);
        yield* playing("s-lost", "u2", "w1", 1);
        yield* playing("s-other", "u3", "w2", 0);
        // Назначена только что: StartSession мог уйти уже в новое соединение.
        yield* insertSession({
          id: "s-new",
          userId: "u4",
          state: "starting",
          workerId: "w1",
          slot: 2,
          stateSince: at(t0, -2),
          agentSeenAt: at(t0, -2),
        });

        yield* runner.handle(
          connected("w1", [
            {
              sessionId: "s-known",
              slot: 0,
              streamUrl: "http://cg-session-s-known:8080",
              gameRunning: true,
            },
            {
              sessionId: "s-ghost",
              slot: 1,
              streamUrl: "http://cg-session-s-ghost:8080",
              gameRunning: true,
            },
          ]),
          t0,
        );

        like(yield* sessionRow("s-lost"), {
          state: "failed",
          failReason: lostOnRestartReason,
          endedAt: t0,
        });
        like(yield* segmentsOf("s-lost"), [{ open: false }]);
        like(yield* sessionRow("s-known"), {
          state: "playing",
          agentSeenAt: t0,
        });
        expect((yield* sessionRow("s-other")).state).toBe("playing");
        expect((yield* sessionRow("s-new")).state).toBe("starting");
        // Контейнер неизвестной сессии гасим, чтобы освободить слот.
        expect(fake.sent).toEqual([
          {
            workerId: "w1",
            command: { _tag: "StopSession", sessionId: "s-ghost" },
          },
        ]);
      }),
    ));

  it("stop request sends StopSession, retried while the agent is away", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          clientSeenAt: t0,
        });
        yield* runner.handle(
          report("w1", { _tag: "GameState", sessionId: "s1", running: true }),
          t0,
        );
        const db = yield* Db;
        yield* db
          .update(sessions)
          .set({ stopRequestedAt: at(t0, 5), clientSeenAt: at(t0, 5) })
          .where(eq(sessions.id, "s1"));

        fake.infos.delete("w1");
        yield* runner.tick(at(t0, 6));
        expect((yield* sessionRow("s1")).state).toBe("stopping");
        like(yield* segmentsOf("s1"), [{ endedAt: at(t0, 6), open: false }]);
        expect(fake.sent).toEqual([]);

        yield* runner.tick(at(t0, 11));
        expect(fake.sent).toEqual([]);

        yield* connectWorker(fake, "w1", 1);
        yield* runner.tick(at(t0, 16));
        yield* runner.tick(at(t0, 21));
        expect(fake.sent).toEqual([
          { workerId: "w1", command: { _tag: "StopSession", sessionId: "s1" } },
        ]);
        expect((yield* sessionRow("s1")).state).toBe("stopping");

        yield* runner.handle(
          report("w1", {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: false,
          }),
          at(t0, 25),
        );
        expect((yield* sessionRow("s1")).state).toBe("ended");
      }),
    ));

  it("credit added mid-session keeps it playing on the next tick (Task 8)", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const db = yield* Db;
        // Фиксированное время — границы месячного периода тарифа предсказуемы.
        const t0 = new Date("2026-06-15T12:00:00.000Z");
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* db
          .insert(tariffs)
          .values({ id: "t-60min", name: "60 минут", monthlyMinutes: 60 });
        yield* db.insert(tariffGrants).values({
          id: "g-u1",
          userId: "u1",
          tariffId: "t-60min",
          startsAt: new Date("2026-06-01T00:00:00.000Z"),
          endsAt: null,
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: at(t0, -3600),
          clientSeenAt: t0,
          lastInputAt: t0,
          agentSeenAt: t0,
        });
        // 60 минут billable — тариф без начисления уже исчерпан.
        yield* insertSegment({
          sessionId: "s1",
          userId: "u1",
          startedAt: at(t0, -3600),
          endedAt: t0,
          billable: true,
          open: false,
        });
        // Начисление посреди сессии — без перезапуска продолжает играть.
        yield* db.insert(minuteCredits).values({
          id: "c1",
          userId: "u1",
          minutes: 30,
          createdAt: at(t0, -60),
        });

        yield* runner.tick(t0);
        like(yield* sessionRow("s1"), { state: "playing", failReason: null });
      }),
    ));

  /** u1 на тарифе 60 мин/мес и s1 `playing` на w1, уже отыгравшая все 60 минут. */
  const seedExhausted = (fake: FakeHub, t0: Date) =>
    Effect.gen(function* () {
      const db = yield* Db;
      yield* seedUsers("u1");
      yield* connectWorker(fake, "w1", 1);
      yield* db
        .insert(tariffs)
        .values({ id: "t-60min", name: "60 минут", monthlyMinutes: 60 });
      yield* db.insert(tariffGrants).values({
        id: "g-u1",
        userId: "u1",
        tariffId: "t-60min",
        startsAt: new Date("2026-06-01T00:00:00.000Z"),
        endsAt: null,
      });
      yield* insertSession({
        id: "s1",
        userId: "u1",
        state: "playing",
        workerId: "w1",
        slot: 0,
        stateSince: at(t0, -3600),
        clientSeenAt: t0,
        lastInputAt: t0,
        agentSeenAt: t0,
      });
      yield* insertSegment({
        sessionId: "s1",
        userId: "u1",
        startedAt: at(t0, -3600),
        endedAt: t0,
        billable: true,
        open: false,
      });
    });

  /** Браузер и агент на месте в момент `now`. */
  const allAlive = (now: Date) =>
    Effect.gen(function* () {
      const db = yield* Db;
      yield* db
        .update(sessions)
        .set({ clientSeenAt: now, lastInputAt: now, agentSeenAt: now })
        .where(eq(sessions.id, "s1"));
    });

  it("remainder already ≤ 0 when first seen: 2-minute warning window, then stop (I3)", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date("2026-06-15T12:00:00.000Z");
        yield* seedExhausted(fake, t0);

        // Первый тик: остаток уже ≤ 0, но окна ещё не было — не останавливаем.
        yield* runner.tick(t0);
        like(yield* sessionRow("s1"), {
          state: "playing",
          failReason: null,
          limitGraceUntil: at(t0, 120),
        });

        // Окно идёт — играем, окно не сдвигается.
        yield* allAlive(at(t0, 119));
        yield* runner.tick(at(t0, 119));
        like(yield* sessionRow("s1"), {
          state: "playing",
          limitGraceUntil: at(t0, 120),
        });

        // Окно кончилось — «Часы закончились».
        yield* allAlive(at(t0, 120));
        yield* runner.tick(at(t0, 120));
        like(yield* sessionRow("s1"), {
          state: "stopping",
          failReason: failReasons.minutesOut,
        });
      }),
    ));

  it("top-up during the warning window clears it and keeps playing (I3)", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const db = yield* Db;
        const t0 = new Date("2026-06-15T12:00:00.000Z");
        yield* seedExhausted(fake, t0);

        yield* runner.tick(t0);
        like(yield* sessionRow("s1"), { limitGraceUntil: at(t0, 120) });

        yield* db.insert(minuteCredits).values({
          id: "c1",
          userId: "u1",
          minutes: 30,
          createdAt: at(t0, 30),
        });
        yield* allAlive(at(t0, 60));
        yield* runner.tick(at(t0, 60));
        like(yield* sessionRow("s1"), {
          state: "playing",
          failReason: null,
          limitGraceUntil: null,
        });
      }),
    ));
});

describe("slot release", () => {
  it("lost agent: failed session keeps its slot until the agent reconnects without it", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u-old", "u-new");
        yield* connectWorker(fake, "w-a", 1);
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          state: "playing",
          workerId: "w-a",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSession({ id: "s-new", userId: "u-new", createdAt: t0 });

        // Таймаут оркестратора (agentLost, >90с без heartbeat'а) — сессия
        // падает, но слот не выпускаем.
        yield* runner.tick(at(t0, 91));
        like(yield* sessionRow("s-old"), {
          state: "failed",
          failReason: failReasons.agentLost,
          slotReleasedAt: null,
        });

        yield* Scheduler.tick(at(t0, 91));
        expect((yield* sessionRow("s-new")).state).toBe("queued");

        // Агент переподключился и не знает про s-old — контейнера нет, слот свободен.
        yield* runner.handle(connected("w-a", []), at(t0, 92));
        like(yield* sessionRow("s-old"), { slotReleasedAt: at(t0, 92) });

        yield* Scheduler.tick(at(t0, 93));
        like(yield* sessionRow("s-new"), {
          state: "starting",
          workerId: "w-a",
          slot: 0,
        });
      }),
    ));

  it("container still running after failure: slot is released by Stopped", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u-old", "u-new");
        yield* connectWorker(fake, "w-a", 1);
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          state: "playing",
          workerId: "w-a",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSession({ id: "s-new", userId: "u-new", createdAt: t0 });

        yield* runner.tick(at(t0, 91));
        expect((yield* sessionRow("s-old")).state).toBe("failed");

        // Переподключение: агент говорит, что контейнер s-old всё ещё жив.
        yield* runner.handle(
          connected("w-a", [
            {
              sessionId: "s-old",
              slot: 0,
              streamUrl: "http://cg-session-s-old:8080",
              gameRunning: true,
            },
          ]),
          at(t0, 92),
        );
        expect(fake.sent).toEqual([
          {
            workerId: "w-a",
            command: { _tag: "StopSession", sessionId: "s-old" },
          },
        ]);
        expect((yield* sessionRow("s-old")).slotReleasedAt).toBeNull();

        yield* Scheduler.tick(at(t0, 93));
        expect((yield* sessionRow("s-new")).state).toBe("queued");

        // Контейнер и правда остановился: агент отчитывается Stopped.
        yield* runner.handle(
          report("w-a", {
            _tag: "Stopped",
            sessionId: "s-old",
            cloudSynced: true,
            profileSaved: true,
          }),
          at(t0, 94),
        );
        like(yield* sessionRow("s-old"), { slotReleasedAt: at(t0, 94) });

        yield* Scheduler.tick(at(t0, 95));
        like(yield* sessionRow("s-new"), {
          state: "starting",
          workerId: "w-a",
          slot: 0,
        });
      }),
    ));

  it("Failed report releases the slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSession({ id: "s2", userId: "u2", createdAt: t0 });

        yield* runner.handle(
          report("w1", { _tag: "Failed", sessionId: "s1", reason: "boom" }),
          at(t0, 5),
        );
        like(yield* sessionRow("s1"), {
          state: "failed",
          failReason: "boom",
          slotReleasedAt: at(t0, 5),
        });

        yield* Scheduler.tick(at(t0, 6));
        like(yield* sessionRow("s2"), {
          state: "starting",
          workerId: "w1",
          slot: 0,
        });
      }),
    ));

  // В отчётах агента нет `StopFinished` — это внутреннее имя события автомата
  // для отчёта `Stopped` (см. LifecycleEvent в lifecycle.ts); брифовый тест
  // "StopFinished releases the slot" соответствует этому отчёту.
  it("Stopped report releases the slot (profile not saved too)", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "stopping",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });
        yield* insertSession({ id: "s2", userId: "u2", createdAt: t0 });

        yield* runner.handle(
          report("w1", {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: false,
          }),
          at(t0, 5),
        );
        like(yield* sessionRow("s1"), {
          state: "ended",
          slotReleasedAt: at(t0, 5),
        });

        yield* Scheduler.tick(at(t0, 6));
        like(yield* sessionRow("s2"), {
          state: "starting",
          workerId: "w1",
          slot: 0,
        });
      }),
    ));

  it("Stopped from another worker does not release the slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* connectWorker(fake, "w2", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "stopping",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w2", {
            _tag: "Stopped",
            sessionId: "s1",
            cloudSynced: true,
            profileSaved: true,
          }),
          at(t0, 5),
        );
        like(yield* sessionRow("s1"), {
          state: "stopping",
          slotReleasedAt: null,
        });
      }),
    ));

  /**
   * Агент сообщил итог (`Stopped`/`Failed`), но его контейнер ещё убирается
   * (`cleanupPending`): слот держится, пока heartbeat называет сессию.
   */
  const cleanupPendingKeepsSlot = (
    agentReport: AgentReport,
    expected: Record<string, unknown>,
  ) =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u-old", "u-new");
        yield* connectWorker(fake, "w-a", 1);
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          state: "stopping",
          workerId: "w-a",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSession({ id: "s-new", userId: "u-new", createdAt: t0 });

        yield* runner.handle(report("w-a", agentReport), at(t0, 5));
        like(yield* sessionRow("s-old"), {
          ...expected,
          slotReleasedAt: null,
        });

        yield* Scheduler.tick(at(t0, 6));
        expect((yield* sessionRow("s-new")).state).toBe("queued");

        // Контейнер ещё убирается: heartbeat называет s-old.
        yield* runner.handle(
          report("w-a", { _tag: "Heartbeat", sessionIds: ["s-old"] }),
          at(t0, 30),
        );
        expect((yield* sessionRow("s-old")).slotReleasedAt).toBeNull();

        // Убран — heartbeat без s-old выпускает слот.
        yield* runner.handle(
          report("w-a", { _tag: "Heartbeat", sessionIds: [] }),
          at(t0, 60),
        );
        like(yield* sessionRow("s-old"), { slotReleasedAt: at(t0, 60) });

        yield* Scheduler.tick(at(t0, 61));
        like(yield* sessionRow("s-new"), {
          state: "starting",
          workerId: "w-a",
          slot: 0,
        });
      }),
    );

  it("Stopped with cleanupPending keeps the slot until a heartbeat without the session", () =>
    cleanupPendingKeepsSlot(
      {
        _tag: "Stopped",
        sessionId: "s-old",
        cloudSynced: false,
        profileSaved: true,
        cleanupPending: true,
      },
      { state: "ended" },
    ));

  it("Failed with cleanupPending keeps the slot until a heartbeat without the session", () =>
    cleanupPendingKeepsSlot(
      {
        _tag: "Failed",
        sessionId: "s-old",
        reason: "boom",
        cleanupPending: true,
      },
      { state: "failed", failReason: "boom" },
    ));

  it("lost agent that stays connected: heartbeat without the session releases the slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u-old", "u-new");
        yield* connectWorker(fake, "w-a", 1);
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          state: "playing",
          workerId: "w-a",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSession({ id: "s-new", userId: "u-new", createdAt: t0 });

        // Таймаут оркестратора (agentLost) — сессия падает, слот не
        // выпускаем; агент при этом остаётся подключён (не переподключается,
        // reconcile не вызывается).
        yield* runner.tick(at(t0, 91));
        expect((yield* sessionRow("s-old")).state).toBe("failed");

        yield* Scheduler.tick(at(t0, 91));
        expect((yield* sessionRow("s-new")).state).toBe("queued");

        // Агент жив и шлёт heartbeat без s-old — контейнера действительно нет.
        yield* runner.handle(
          report("w-a", { _tag: "Heartbeat", sessionIds: [] }),
          at(t0, 92),
        );
        like(yield* sessionRow("s-old"), { slotReleasedAt: at(t0, 92) });

        yield* Scheduler.tick(at(t0, 93));
        like(yield* sessionRow("s-new"), {
          state: "starting",
          workerId: "w-a",
          slot: 0,
        });
      }),
    ));

  it("heartbeat that still lists the session keeps the slot", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u-old", "u-new");
        yield* connectWorker(fake, "w-a", 1);
        yield* insertSession({
          id: "s-old",
          userId: "u-old",
          state: "playing",
          workerId: "w-a",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSession({ id: "s-new", userId: "u-new", createdAt: t0 });

        yield* runner.tick(at(t0, 91));
        expect((yield* sessionRow("s-old")).state).toBe("failed");

        // Контейнер ещё не погашен: heartbeat по-прежнему называет s-old.
        yield* runner.handle(
          report("w-a", { _tag: "Heartbeat", sessionIds: ["s-old"] }),
          at(t0, 92),
        );
        expect((yield* sessionRow("s-old")).slotReleasedAt).toBeNull();

        yield* Scheduler.tick(at(t0, 93));
        expect((yield* sessionRow("s-new")).state).toBe("queued");
      }),
    ));

  it("just scheduled session keeps its slot on reconnect", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        yield* connectWorker(fake, "w1", 2);
        // Назначена моложе RECONCILE_GRACE_MS: StartSession мог уйти уже в
        // новое соединение, агент о ней законно не знает.
        yield* insertSession({
          id: "s-new",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: at(t0, -(RECONCILE_GRACE_MS / 1000) + 2),
          agentSeenAt: at(t0, -(RECONCILE_GRACE_MS / 1000) + 2),
        });
        // Давно остановленная и забытая сессия на том же воркере: сверка
        // должна её выпустить той же проверкой, что и свежую starting — не
        // трогать.
        yield* insertSession({
          id: "s-ended",
          userId: "u2",
          state: "ended",
          workerId: "w1",
          slot: 1,
        });

        yield* runner.handle(connected("w1", []), t0);

        like(yield* sessionRow("s-new"), {
          state: "starting",
          slotReleasedAt: null,
        });
        like(yield* sessionRow("s-ended"), {
          state: "ended",
          slotReleasedAt: t0,
        });
      }),
    ));
});

describe("session repo", () => {
  it("apply keeps stateSince on an unchanged state and runs ops in order", () =>
    run(() =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "disconnected",
          stateSince: t0,
        });

        yield* SessionRepo.apply(
          "s1",
          {
            state: "disconnected",
            ops: [{ _tag: "Open", at: at(t0, 1), billable: false }],
            command: null,
            failReason: null,
          },
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).stateSince).toEqual(t0);

        // MarkOpenBillable → Close → Open: помечен и закрыт старый, открыт новый.
        yield* SessionRepo.apply(
          "s1",
          {
            state: "playing",
            ops: [
              { _tag: "MarkOpenBillable" },
              { _tag: "Close", at: at(t0, 30) },
              { _tag: "Open", at: at(t0, 30), billable: true },
            ],
            command: null,
            failReason: null,
          },
          at(t0, 30),
        );
        like(yield* sessionRow("s1"), {
          state: "playing",
          stateSince: at(t0, 30),
          endedAt: null,
        });
        like(yield* segmentsOf("s1"), [
          {
            startedAt: at(t0, 1),
            endedAt: at(t0, 30),
            billable: true,
            open: false,
          },
          {
            startedAt: at(t0, 30),
            endedAt: at(t0, 30),
            billable: true,
            open: true,
          },
        ]);

        yield* SessionRepo.apply(
          "s1",
          {
            state: "failed",
            ops: [{ _tag: "Close", at: at(t0, 31) }],
            command: null,
            failReason: "boom",
          },
          at(t0, 40),
        );
        like(yield* sessionRow("s1"), {
          state: "failed",
          stateSince: at(t0, 40),
          endedAt: at(t0, 40),
          failReason: "boom",
        });
        like((yield* segmentsOf("s1"))[1], {
          endedAt: at(t0, 31),
          open: false,
        });
      }),
    ));
});

describe("fix round 1", () => {
  it("orchestrator restart gives every agent a full timeout to reconnect", () => {
    const started = new Date();
    return run(
      (fake) =>
        Effect.gen(function* () {
          const runner = yield* SessionRunner;
          yield* seedUsers("u1", "u2");
          yield* connectWorker(fake, "w1", 1);
          yield* connectWorker(fake, "w2", 1);
          // Перед простоем оркестратора: игра шла, последний heartbeat 10 мин назад.
          for (const [id, userId, workerId] of [
            ["s1", "u1", "w1"],
            ["s2", "u2", "w2"],
          ] as const) {
            yield* insertSession({
              id,
              userId,
              state: "playing",
              workerId,
              slot: 0,
              stateSince: at(started, -1200),
              agentSeenAt: at(started, -600),
            });
            yield* insertSegment({
              sessionId: id,
              userId,
              startedAt: at(started, -1200),
              endedAt: at(started, -600),
            });
          }
          const both = ["s1", "s2"];

          yield* clientAlive(both, at(started, 1));
          yield* runner.tick(at(started, 1));
          expect((yield* sessionRow("s1")).state).toBe("playing");
          expect((yield* sessionRow("s2")).state).toBe("playing");

          // w1 переподключился, игра идёт; w2 так и не вернулся.
          yield* runner.handle(
            connected("w1", [
              {
                sessionId: "s1",
                slot: 0,
                streamUrl: "http://cg-session-s1:8080",
                gameRunning: true,
              },
            ]),
            at(started, 20),
          );
          like(yield* sessionRow("s1"), {
            state: "playing",
            agentSeenAt: at(started, 20),
          });
          like(yield* segmentsOf("s1"), [
            { endedAt: at(started, 20), open: true },
          ]);

          yield* clientAlive(both, at(started, 85));
          yield* runner.tick(at(started, 85));
          expect((yield* sessionRow("s1")).state).toBe("playing");
          expect((yield* sessionRow("s2")).state).toBe("playing");

          yield* clientAlive(both, at(started, 95));
          yield* runner.tick(at(started, 95));
          expect((yield* sessionRow("s1")).state).toBe("playing");
          like(yield* sessionRow("s2"), {
            state: "failed",
            failReason: failReasons.agentLost,
          });
          // Простой оркестратора не оплачивается: отрезок — до последнего heartbeat'а.
          like(yield* segmentsOf("s2"), [
            { endedAt: at(started, -600), open: false },
          ]);
          expect(fake.sent).toEqual([]);
        }),
      { startedAt: started },
    );
  });

  it("reconnect: grace by stateSince, stopping ends, exited game is not extended", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2", "u3", "u4", "u5");
        yield* connectWorker(fake, "w1", 5);
        // Назначена 2 с назад (heartbeat'а по ней ещё не было — agentSeenAt старый).
        yield* insertSession({
          id: "s-new",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: at(t0, -2),
          agentSeenAt: at(t0, -120),
        });
        // В starting давно, heartbeat свежий, но агент о ней не знает.
        yield* insertSession({
          id: "s-stale",
          userId: "u2",
          state: "starting",
          workerId: "w1",
          slot: 1,
          stateSince: at(t0, -60),
          agentSeenAt: at(t0, -2),
        });
        // Контейнер гасился и за время обрыва погас.
        yield* insertSession({
          id: "s-stopping",
          userId: "u3",
          state: "stopping",
          workerId: "w1",
          slot: 2,
          stateSince: at(t0, -30),
          agentSeenAt: at(t0, -30),
        });
        // Игра шла, к переподключению закрылась (gameRunning=false).
        yield* insertSession({
          id: "s-exited",
          userId: "u4",
          state: "playing",
          workerId: "w1",
          slot: 3,
          stateSince: at(t0, -300),
          agentSeenAt: at(t0, -60),
        });
        yield* insertSegment({
          sessionId: "s-exited",
          userId: "u4",
          startedAt: at(t0, -300),
          endedAt: at(t0, -60),
        });
        // Игра ещё не запущена (gameRunning=false в starting).
        yield* insertSession({
          id: "s-loading",
          userId: "u5",
          state: "starting",
          workerId: "w1",
          slot: 4,
          stateSince: at(t0, -40),
          agentSeenAt: at(t0, -40),
        });

        const entry = (sessionId: string, slot: number) => ({
          sessionId,
          slot,
          streamUrl: `http://cg-session-${sessionId}:8080`,
          gameRunning: false,
        });
        yield* runner.handle(
          connected("w1", [entry("s-exited", 3), entry("s-loading", 4)]),
          t0,
        );

        expect((yield* sessionRow("s-new")).state).toBe("starting");
        like(yield* sessionRow("s-stale"), {
          state: "failed",
          failReason: lostOnRestartReason,
        });
        like(yield* sessionRow("s-stopping"), {
          state: "ended",
          failReason: null,
          endedAt: t0,
        });
        like(yield* sessionRow("s-exited"), {
          state: "stopping",
          agentSeenAt: t0,
        });
        like(yield* segmentsOf("s-exited"), [
          { endedAt: at(t0, -60), open: false },
        ]);
        like(yield* sessionRow("s-loading"), {
          state: "starting",
          agentSeenAt: t0,
          streamUrl: "http://cg-session-s-loading:8080",
        });
        // GameExited сам по себе контейнер не гасит; неизвестных сессий нет.
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("heartbeat from another worker or for other sessions changes nothing", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* connectWorker(fake, "w2", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });
        yield* insertSegment({
          sessionId: "s1",
          userId: "u1",
          startedAt: t0,
          endedAt: t0,
        });

        yield* runner.handle(
          report("w2", { _tag: "Heartbeat", sessionIds: ["s1"] }),
          at(t0, 10),
        );
        yield* runner.handle(
          report("w1", { _tag: "Heartbeat", sessionIds: ["s-other"] }),
          at(t0, 20),
        );
        like(yield* sessionRow("s1"), { agentSeenAt: t0 });
        like(yield* segmentsOf("s1"), [{ endedAt: t0, open: true }]);

        yield* runner.handle(
          report("w1", { _tag: "Heartbeat", sessionIds: ["s1"] }),
          at(t0, 30),
        );
        like(yield* sessionRow("s1"), { agentSeenAt: at(t0, 30) });
        like(yield* segmentsOf("s1"), [{ endedAt: at(t0, 30) }]);
      }),
    ));

  it("undelivered StartSession reverts only that session; delivered ones stay", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        yield* connectWorker(fake, "w-a", 1);
        yield* connectWorker(fake, "w-b", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          createdAt: at(t0, -20),
        });
        yield* insertSession({
          id: "s2",
          userId: "u2",
          createdAt: at(t0, -10),
          stateSince: at(t0, -10),
        });
        fake.state.refuse = (workerId) => workerId === "w-b";

        yield* Scheduler.tick(t0);

        like(yield* sessionRow("s1"), {
          state: "starting",
          workerId: "w-a",
          slot: 0,
        });
        like(yield* sessionRow("s2"), {
          state: "queued",
          workerId: null,
          slot: null,
          agentSeenAt: null,
          stateSince: at(t0, -10),
        });
        expect(fake.sent.map((s) => s.command)).toMatchObject([
          { _tag: "StartSession", sessionId: "s1" },
        ]);

        fake.state.refuse = () => false;
        yield* Scheduler.tick(at(t0, 2));
        like(yield* sessionRow("s2"), {
          state: "starting",
          workerId: "w-b",
          slot: 0,
        });
      }),
    ));

  it("queued session with a stop request is ended, not started", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          clientSeenAt: t0,
          stopRequestedAt: t0,
        });

        yield* Scheduler.tick(t0);
        like(yield* sessionRow("s1"), { state: "queued", workerId: null });
        expect(fake.sent).toEqual([]);

        yield* runner.tick(at(t0, 1));
        like(yield* sessionRow("s1"), { state: "ended", endedAt: at(t0, 1) });
        expect(fake.sent).toEqual([]);
      }),
    ));

  it("one scheduler pass places at most SCHEDULE_BATCH sessions", () =>
    run((fake) =>
      Effect.gen(function* () {
        const t0 = new Date();
        const count = Scheduler.SCHEDULE_BATCH + 1;
        const ids = Array.from({ length: count }, (_, i) => `q${i}`);
        yield* seedUsers(...ids.map((id) => `u-${id}`));
        yield* connectWorker(fake, "w1", count + 5);
        for (const [i, id] of ids.entries())
          yield* insertSession({
            id,
            userId: `u-${id}`,
            createdAt: at(t0, i - count),
          });

        yield* Scheduler.tick(t0);
        expect(fake.sent).toHaveLength(Scheduler.SCHEDULE_BATCH);
        // Остаётся самая новая.
        expect((yield* sessionRow(ids[count - 1] ?? "")).state).toBe("queued");
        expect((yield* sessionRow("q0")).slot).toBe(0);

        yield* Scheduler.tick(at(t0, 2));
        expect(fake.sent).toHaveLength(count);
      }),
    ));
});

describe("stream url pin", () => {
  it("StreamReady or reconnect with a foreign streamUrl is ignored", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 2);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });

        // Чужой хост, чужая сессия, другой порт, путь, https, учётные данные.
        for (const streamUrl of [
          "http://169.254.169.254:8080",
          "http://cg-session-s2:8080",
          "http://cg-session-s1:8081",
          "http://cg-session-s1:8080/admin",
          "https://cg-session-s1:8080",
          "http://x:y@cg-session-s1:8080",
          "not a url",
        ])
          yield* runner.handle(
            report("w1", { _tag: "StreamReady", sessionId: "s1", streamUrl }),
            at(t0, 1),
          );
        expect((yield* sessionRow("s1")).streamUrl).toBeNull();

        // Переподключение агента с поддельным адресом тоже не записывает его.
        yield* runner.handle(
          connected("w1", [
            {
              sessionId: "s1",
              slot: 0,
              streamUrl: "http://evil.example:8080",
              gameRunning: false,
            },
          ]),
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).streamUrl).toBeNull();

        // Правильный адрес записывается в каноническом виде.
        yield* runner.handle(
          report("w1", {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl: "http://cg-session-s1:8080/",
          }),
          at(t0, 3),
        );
        expect((yield* sessionRow("s1")).streamUrl).toBe(
          "http://cg-session-s1:8080",
        );
      }),
    ));
});

describe("stream access (задача «Ссылка на сессию»)", () => {
  it("StreamReady protected=true пишет stream_protected = true; без protected — false", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl: "http://cg-session-s1:8080",
            protected: true,
          }),
          at(t0, 1),
        );
        expect((yield* sessionRow("s1")).streamProtected).toBe(true);

        // Повторный StreamReady без `protected` переписывает флаг обратно —
        // пишется явный `report.protected === true`, а не только при первом
        // включении (иначе переход в незащищённый режим не отразился бы).
        yield* runner.handle(
          report("w1", {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl: "http://cg-session-s1:8080",
          }),
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).streamProtected).toBe(false);
      }),
    ));

  it("StreamReady sharedKeyboard=true пишет stream_shared_keyboard = true; без поля — false", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl: "http://cg-session-s1:8080",
            sharedKeyboard: true,
          }),
          at(t0, 1),
        );
        expect((yield* sessionRow("s1")).streamSharedKeyboard).toBe(true);

        // Повторный StreamReady без `sharedKeyboard` переписывает флаг
        // обратно — как и `protected`, пишется явный `report.sharedKeyboard
        // === true`, а не только при первом включении.
        yield* runner.handle(
          report("w1", {
            _tag: "StreamReady",
            sessionId: "s1",
            streamUrl: "http://cg-session-s1:8080",
          }),
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).streamSharedKeyboard).toBe(false);
      }),
    ));

  it("StreamAccessApplied 5 после 7 оставляет access_applied_version = 7", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          accessVersion: 7,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "StreamAccessApplied",
            sessionId: "s1",
            version: 7,
          }),
          at(t0, 1),
        );
        expect((yield* sessionRow("s1")).accessAppliedVersion).toBe(7);

        // Отчёт о старой версии (гонка/повтор доставки) не откатывает назад.
        yield* runner.handle(
          report("w1", {
            _tag: "StreamAccessApplied",
            sessionId: "s1",
            version: 5,
          }),
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).accessAppliedVersion).toBe(7);
      }),
    ));

  it("Connected сбрасывает access_applied_version сессий этого сервера, следующий тик снова шлёт SetStreamAccess", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          capabilities: [STREAM_ACCESS_CAPABILITY],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          streamUrl: "http://cg-session-s1:8080",
          streamToken: "owner-token",
          streamProtected: true,
          accessVersion: 1,
          accessAppliedVersion: 1,
        });

        // Переподключение агента (например, после перезапуска контейнера
        // Selkies) могло потерять предыдущую `SetStreamAccess` — сброс
        // `access_applied_version`, чтобы следующий тик отправил её снова.
        // `running` несёт эту же сессию, иначе `reconcile` счёл бы её
        // потерянной и завалил сессию.
        yield* runner.handle(
          connected("w1", [
            {
              sessionId: "s1",
              slot: 0,
              streamUrl: "http://cg-session-s1:8080",
              gameRunning: true,
            },
          ]),
          at(t0, 1),
        );
        expect((yield* sessionRow("s1")).accessAppliedVersion).toBeNull();

        yield* runner.tick(at(t0, 2));
        const sent = fake.sent.find(
          (s) =>
            s.command._tag === "SetStreamAccess" &&
            s.command.sessionId === "s1",
        );
        expect(sent).toBeDefined();
        expect(
          sent!.command._tag === "SetStreamAccess"
            ? sent!.command.version
            : undefined,
        ).toBe(1);
      }),
    ));

  it("тик шлёт SetStreamAccess с полной таблицей и текущей версией; при applied == version — не шлёт", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          capabilities: [STREAM_ACCESS_CAPABILITY],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          streamUrl: "http://cg-session-s1:8080",
          streamToken: "owner-token",
          streamProtected: true,
          accessVersion: 3,
        });

        yield* runner.tick(at(t0, 1));
        const sent = fake.sent.find(
          (s) => s.command._tag === "SetStreamAccess",
        );
        expect(sent).toBeDefined();
        like(sent!.command, {
          _tag: "SetStreamAccess",
          sessionId: "s1",
          version: 3,
          tokens: [{ role: "controller", slot: 1, mkControl: true }],
        });

        // Агент подтвердил ровно текущую версию — повторный тик больше ничего
        // не шлёт (`pendingAccess` её больше не возвращает).
        yield* runner.handle(
          report("w1", {
            _tag: "StreamAccessApplied",
            sessionId: "s1",
            version: 3,
          }),
          at(t0, 2),
        );
        fake.sent.length = 0;
        yield* runner.tick(at(t0, 3));
        expect(
          fake.sent.some((s) => s.command._tag === "SetStreamAccess"),
        ).toBe(false);
      }),
    ));

  it("pendingAccess возвращает kbControl гостя — в таблице у него kbControl true", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          capabilities: [STREAM_ACCESS_CAPABILITY],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          streamUrl: "http://cg-session-s1:8080",
          streamToken: "owner-token",
          streamProtected: true,
          accessVersion: 1,
          shareCode: "ABC123",
        });
        const db = yield* Db;
        yield* db.insert(sessionGuests).values({
          id: "g1",
          sessionId: "s1",
          name: "Гость",
          secretHash: "h",
          streamToken: "guest-token",
          slot: 2,
          kbControl: true,
        });

        yield* runner.tick(at(t0, 1));
        const sent = fake.sent.find(
          (s) => s.command._tag === "SetStreamAccess",
        );
        expect(sent).toBeDefined();
        like(sent!.command, {
          _tag: "SetStreamAccess",
          sessionId: "s1",
          tokens: [
            { role: "controller", slot: 1, mkControl: true, kbControl: true },
            {
              role: "viewer",
              slot: 2,
              mkControl: false,
              kbControl: true,
            },
          ],
        });
      }),
    ));

  it("серверу без способности stream-access не шлёт SetStreamAccess", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          streamUrl: "http://cg-session-s1:8080",
          streamToken: "owner-token",
          streamProtected: true,
          accessVersion: 1,
        });

        yield* runner.tick(at(t0, 1));
        expect(
          fake.sent.some((s) => s.command._tag === "SetStreamAccess"),
        ).toBe(false);
      }),
    ));

  it("UPDATE access_version → SetStreamAccess без ожидания тика (слушатель)", () => {
    const fake = makeFakeHub();
    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const t0 = new Date();
          yield* seedUsers("u1");
          yield* connectWorker(fake, "w1", 1, {
            capabilities: [STREAM_ACCESS_CAPABILITY],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            state: "playing",
            workerId: "w1",
            slot: 0,
            stateSince: t0,
            agentSeenAt: t0,
            streamUrl: "http://cg-session-s1:8080",
            streamToken: "owner-token",
            streamProtected: true,
            accessVersion: 1,
          });

          const db = yield* Db;
          yield* db
            .update(sessions)
            .set({ accessVersion: 2 })
            .where(eq(sessions.id, "s1"));

          // `StreamAccessListener` слушает `session_access_changed` в своём
          // соединении — ждём не тик раннера (5 с), а срабатывание триггера БД.
          yield* Effect.sleep("500 millis");

          const sent = fake.sent.find(
            (s) =>
              s.command._tag === "SetStreamAccess" &&
              s.command.sessionId === "s1",
          );
          expect(sent).toBeDefined();
          expect(
            sent!.command._tag === "SetStreamAccess"
              ? sent!.command.version
              : undefined,
          ).toBe(2);
        }),
      ).pipe(
        Effect.provideService(References.MinimumLogLevel, "Error"),
        Effect.provide(
          StreamAccess.StreamAccessListener.layer.pipe(
            Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
            Layer.provideMerge(DbTest),
          ),
        ),
      ),
    );
  });

  it("сбой обработки одного уведомления не останавливает слушателя — следующее уведомление всё равно шлёт SetStreamAccess", () => {
    const fake = makeFakeHub();
    const logged: Array<{ level: string; message: unknown }> = [];
    const capture = Logger.make(({ logLevel, message }) => {
      logged.push({ level: logLevel, message });
    });
    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const t0 = new Date();
          yield* seedUsers("u1");
          yield* connectWorker(fake, "w1", 1, {
            capabilities: [STREAM_ACCESS_CAPABILITY],
          });
          yield* insertSession({
            id: "s1",
            userId: "u1",
            state: "playing",
            workerId: "w1",
            slot: 0,
            stateSince: t0,
            agentSeenAt: t0,
            streamUrl: "http://cg-session-s1:8080",
            streamToken: "owner-token",
            streamProtected: true,
            accessVersion: 1,
          });

          const db = yield* Db;

          // Первое уведомление: `hub.send` падает дефектом — имитирует сбой
          // `pendingAccess` (в проде ошибка БД, схлопнутая `Effect.orDie`).
          // Цикл прослушивания не должен из-за этого умереть.
          fake.state.refuse = () => {
            throw new Error("boom: имитация дефекта обработчика");
          };
          yield* db
            .update(sessions)
            .set({ accessVersion: 2 })
            .where(eq(sessions.id, "s1"));
          yield* Effect.sleep("500 millis");

          expect(
            fake.sent.some((s) => s.command._tag === "SetStreamAccess"),
          ).toBe(false);
          expect(
            logged.some(
              (entry) =>
                entry.level === "Error" &&
                Array.isArray(entry.message) &&
                entry.message[0] ===
                  "Stream access sync failed for notification" &&
                (entry.message[1] as { sessionId?: string }).sessionId === "s1",
            ),
          ).toBe(true);

          // Второе уведомление, после «починки» — слушатель всё ещё жив и
          // шлёт таблицу доступа как обычно.
          fake.state.refuse = () => false;
          yield* db
            .update(sessions)
            .set({ accessVersion: 3 })
            .where(eq(sessions.id, "s1"));
          yield* Effect.sleep("500 millis");

          const sent = fake.sent.find(
            (s) =>
              s.command._tag === "SetStreamAccess" &&
              s.command.sessionId === "s1",
          );
          expect(sent).toBeDefined();
          expect(
            sent!.command._tag === "SetStreamAccess"
              ? sent!.command.version
              : undefined,
          ).toBe(3);
        }),
      ).pipe(
        Effect.provide(
          StreamAccess.StreamAccessListener.layer.pipe(
            Layer.provideMerge(Layer.succeed(AgentHub, fake.hub)),
            Layer.provideMerge(DbTest),
            // Фоновый цикл слушателя форкается при сборке самого слоя — логгер
            // и уровень логов нужно подать в ту же цепочку слоёв, а не снаружи
            // вокруг тела теста (иначе дефект внутри цикла пишется через
            // дефолтный логгер мимо `capture`, как в соседних фоновых слоях,
            // например `workerAuth.test.ts`).
            Layer.provideMerge(Logger.layer([capture])),
            Layer.provideMerge(
              Layer.succeed(References.MinimumLogLevel, "Error"),
            ),
          ),
        ),
      ),
    );
  });

  it("StreamAccessFailed — предупреждение в логе с sessionId и версией", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1, {
          capabilities: [STREAM_ACCESS_CAPABILITY],
        });
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "playing",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
          agentSeenAt: t0,
          accessVersion: 5,
        });

        const logged: Array<{ level: string; message: unknown }> = [];
        const capture = Logger.make(({ logLevel, message }) => {
          logged.push({ level: logLevel, message });
        });
        yield* runner
          .handle(
            report("w1", {
              _tag: "StreamAccessFailed",
              sessionId: "s1",
              version: 5,
              reason: "agent rejected table",
            }),
            at(t0, 1),
          )
          .pipe(
            Effect.provide(Logger.layer([capture])),
            Effect.provideService(References.MinimumLogLevel, "Warn"),
          );

        expect(logged).toEqual([
          {
            level: "Warn",
            message: [
              "Stream access rejected by agent",
              {
                workerId: "w1",
                sessionId: "s1",
                version: 5,
                reason: "agent rejected table",
              },
            ],
          },
        ]);
      }),
    ));
});

describe("session stage", () => {
  it("SessionStage report stores the stage of an active session on its worker", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1", "u2");
        yield* connectWorker(fake, "w1", 2);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });
        yield* insertSession({
          id: "s2",
          userId: "u2",
          state: "ended",
          workerId: "w1",
          slot: 1,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
          }),
          at(t0, 1),
        );
        expect((yield* sessionRow("s1")).stage).toBe("login");

        // Отчёт от другого воркера той же сессии игнорируется.
        yield* runner.handle(
          report("w-other", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "prepare",
          }),
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).stage).toBe("login");

        // Сессия уже ended — отчёт игнорируется.
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s2",
            stage: "login",
          }),
          at(t0, 3),
        );
        expect((yield* sessionRow("s2")).stage).toBeNull();
      }),
    ));

  it("setStage ignores an earlier stage", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "loading",
          }),
          at(t0, 1),
        );
        expect((yield* sessionRow("s1")).stage).toBe("loading");

        // Этап раньше уже записанного — индекс в SessionStage меньше, игнорируется.
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
          }),
          at(t0, 2),
        );
        expect((yield* sessionRow("s1")).stage).toBe("loading");
      }),
    ));

  it("setStage records a mark once per stage, at the orchestrator's now", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
          }),
          at(t0, 1),
        );
        // Тот же этап повторно (например, агент переподключился и шлёт его
        // заново) — `forwardOnly` не меняет строку, вторая отметка не пишется.
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
          }),
          at(t0, 2),
        );
        like(yield* stageMarksOf("s1"), [{ stage: "login", at: at(t0, 1) }]);

        // Более ранний этап после уже записанного позднего — отметки нет.
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "computer",
          }),
          at(t0, 3),
        );
        like(yield* stageMarksOf("s1"), [{ stage: "login", at: at(t0, 1) }]);
      }),
    ));

  it("setStage marks the last stage (visible) too", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "visible",
          }),
          at(t0, 1),
        );
        like(yield* stageMarksOf("s1"), [{ stage: "visible", at: at(t0, 1) }]);
      }),
    ));
});

// Окна Steam при запуске (SessionRepo.setSteamDialog, lifecycle.ts поднимает
// таймаут старта, пока steamDialogLast не null).
describe("steam dialog", () => {
  it("SessionStage with a dialog title fills steamDialogTitle/Last/Since", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 1),
        );
        like(yield* sessionRow("s1"), {
          steamDialogTitle: "Error - Steam",
          steamDialogLast: "Error - Steam",
          steamDialogSince: at(t0, 1),
        });
      }),
    ));

  it("the same dialog title repeated does not move steamDialogSince", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 1),
        );
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 5),
        );
        like(yield* sessionRow("s1"), {
          steamDialogTitle: "Error - Steam",
          steamDialogSince: at(t0, 1),
        });
      }),
    ));

  it("dialog: null clears the title but keeps the last seen title", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 1),
        );
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: null,
          }),
          at(t0, 2),
        );
        like(yield* sessionRow("s1"), {
          steamDialogTitle: null,
          steamDialogSince: null,
          steamDialogLast: "Error - Steam",
        });
      }),
    ));

  it("a report without the dialog field leaves the columns unchanged", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 1),
        );
        // Старый агент (или тот же агент без изменений окна) не шлёт `dialog`
        // — окно не трогаем, даром что этап меняется.
        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "prepare",
          }),
          at(t0, 2),
        );
        like(yield* sessionRow("s1"), {
          stage: "prepare",
          steamDialogTitle: "Error - Steam",
          steamDialogSince: at(t0, 1),
          steamDialogLast: "Error - Steam",
        });
      }),
    ));

  it("an open window keeps starting past the plain 15-minute timeout", () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 1),
        );
        // Агент и браузер на связи (не об этом тест) — иначе 16 мин без
        // heartbeat'а/клиента валят сессию по agentLost/clientGone раньше,
        // чем успеет сработать startTimeout.
        yield* db
          .update(sessions)
          .set({
            agentSeenAt: at(t0, 16 * 60 - 10),
            clientSeenAt: at(t0, 16 * 60 - 10),
            lastInputAt: at(t0, 16 * 60 - 10),
          })
          .where(eq(sessions.id, "s1"));
        // 16 мин — без окна сессия встала бы уже на 15-й; snapshotOf читает
        // steamDialogLast из строки и поднимает лимит до потолка 30.
        yield* runner.tick(at(t0, 16 * 60));
        like(yield* sessionRow("s1"), { state: "starting" });
      }),
    ));

  it('"Session state changed" log at a start timeout with a window carries steamDialog', () =>
    run((fake) =>
      Effect.gen(function* () {
        const runner = yield* SessionRunner;
        const db = yield* Db;
        const t0 = new Date();
        yield* seedUsers("u1");
        yield* connectWorker(fake, "w1", 1);
        yield* insertSession({
          id: "s1",
          userId: "u1",
          state: "starting",
          workerId: "w1",
          slot: 0,
          stateSince: t0,
        });

        yield* runner.handle(
          report("w1", {
            _tag: "SessionStage",
            sessionId: "s1",
            stage: "login",
            dialog: "Error - Steam",
          }),
          at(t0, 1),
        );
        // Агент и браузер на связи — иначе 31 мин без heartbeat'а/клиента
        // валят сессию по agentLost/clientGone раньше, чем успеет сработать
        // startTimeout.
        yield* db
          .update(sessions)
          .set({
            agentSeenAt: at(t0, 31 * 60 - 10),
            clientSeenAt: at(t0, 31 * 60 - 10),
            lastInputAt: at(t0, 31 * 60 - 10),
          })
          .where(eq(sessions.id, "s1"));

        const logged: Array<{ level: string; message: unknown }> = [];
        const capture = Logger.make(({ logLevel, message }) => {
          const first = Array.isArray(message) ? message[0] : message;
          if (first === "Session state changed")
            logged.push({ level: logLevel, message });
        });
        // Потолок 30 мин — без окна сессия встала бы на 15-й минуте.
        yield* runner
          .tick(at(t0, 31 * 60))
          .pipe(
            Effect.provide(Logger.layer([capture])),
            Effect.provideService(References.MinimumLogLevel, "Info"),
          );
        expect(logged).toEqual([
          {
            level: "Info",
            message: [
              "Session state changed",
              {
                sessionId: "s1",
                from: "starting",
                to: "stopping",
                reason: failReasons.startTimeout,
                steamDialog: "Error - Steam",
              },
            ],
          },
        ]);
        like(yield* sessionRow("s1"), { state: "stopping" });
      }),
    ));
});
