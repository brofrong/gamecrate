// Тесты фонового цикла Epic Games Store (план «Epic Games Store», задача 9): попытки привязки
// по коду устройства от `pending` до итога, очередь синхронизаций и очередь отзывов. `EpicClient`
// подменён фейком (`fakeEpicClient.ts`), `EpicTokens` — боевой слой на тестовом `SEED_KEY`
// (`epicTokens.test.ts`), чтобы проверять настоящие строки `epic_accounts`/`epic_logins`, а не
// заглушку. Фоновый цикл опрашивает код устройства не чаще раза в 5 секунд (`MIN_POLL_INTERVAL`)
// — реальным временем это было бы медленно, поэтому долгие ожидания двигает виртуальный
// `TestClock.adjust`. Но сама попытка идёт в отдельном fiber'е через настоящую БД (как и
// `tunnel.test.ts`), поэтому после каждого `adjust` ждём итог через `waitFor` — настоящими,
// а не виртуальными паузами (`Effect.promise`, минуя `Clock`), чтобы не словить гонку между
// продвижением времени и обращением к Postgres фонового fiber'а.
import { describe, expect, it } from "bun:test";
import { Db, epicAccounts, epicLogins, epicRevocations, saveEgsSettings, user } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { epicAccountTakenReason, epicDisabledReason, epicLoginRetryReason } from "@cg/rpc";
import { eq } from "drizzle-orm";
import { Clock, Effect, Layer, Redacted, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { EpicClient, EpicError, type EpicTokenSet } from "../src/epic/EpicClient";
import { EpicRunner } from "../src/epic/EpicRunner";
import { EpicTokens } from "../src/epic/EpicTokens";
import { seal } from "../src/Sealed";
import { makeFakeEpicClient } from "./fakeEpicClient";
import { testSeedKeyBytes } from "./seedKey";

/** Привязка шифротекста — ровно как в `EpicTokens.ts` (не экспортируется оттуда, воспроизводим). */
const aadOf = (userId: string, accountId: string) => JSON.stringify([userId, accountId]);

const sealRefreshToken = (userId: string, accountId: string, refreshToken: string) =>
  seal(testSeedKeyBytes, aadOf(userId, accountId), JSON.stringify({ refreshToken }));

const tokenSet = (overrides: Partial<EpicTokenSet> = {}): EpicTokenSet => ({
  accessToken: Redacted.make("launcher-access"),
  accessExpiresAt: new Date("2099-01-01T00:00:00Z"),
  refreshToken: Redacted.make("launcher-refresh"),
  refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
  accountId: "epic-default",
  displayName: "Player",
  ...overrides,
});

const deviceAuth = (
  overrides: Partial<{
    userCode: string;
    verifyUrl: string;
    expiresIn: number;
    interval: number;
    deviceCode: string;
  }> = {},
) => ({
  deviceCode: Redacted.make(overrides.deviceCode ?? "device-code"),
  userCode: overrides.userCode ?? "USER-CODE",
  verifyUrl: overrides.verifyUrl ?? "https://epicgames.com/activate",
  expiresIn: overrides.expiresIn ?? 600,
  interval: overrides.interval ?? 1,
});

type Env = Db | EpicTokens | EpicClient | Scope.Scope;

/** По образцу `epicTokens.test.ts`: `Db` — одна временная база на весь вызов, `TestClock` — только
 * вокруг `body` (подхват строк до старта раннера идёт настоящим временем, оно не используется). */
const run = <A, E>(body: Effect.Effect<A, E, Env>, clientLayer: Layer.Layer<EpicClient>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seedUser("u1");
        yield* seedUser("u2");
        return yield* body.pipe(Effect.provide(TestClock.layer()));
      }),
    ).pipe(
      Effect.provide(
        EpicTokens.layer(testSeedKeyBytes).pipe(
          Layer.provideMerge(clientLayer),
          Layer.provideMerge(DbTest),
        ),
      ),
    ),
  );

/** Раннер с коротким интервалом тика — все тесты продвигают время сами через `TestClock.adjust`. */
const startRunner = () => Layer.build(EpicRunner.layerWith({ interval: "20 millis" }));

/** Ждёт условие настоящим временем (не дольше ~1.5 c): `TestClock.adjust` отпускает виртуальный
 * сон в фоновом fiber'е, но его обращения к Postgres — настоящий async, которому нужно дать
 * настоящие же такты цикла событий, а не виртуальные. */
const waitFor = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
  what = "condition",
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    for (let i = 0; i < 300; i++) {
      const value = yield* read;
      if (done(value)) return value;
      yield* Effect.promise(() => Bun.sleep(5));
    }
    return yield* Effect.die(new Error(`timed out waiting for ${what}`));
  });

const seedUser = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(user).values({ id, name: id, email: `${id}@example.invalid`, emailVerified: true });
  });

/** Новая попытка привязки (`pending`); возвращает её `id`. */
const insertLogin = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .insert(epicLogins)
      .values({ userId, state: "pending" })
      .returning({ id: epicLogins.id });
    return row!.id;
  });

const loginRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(epicLogins).where(eq(epicLogins.id, id));
    if (row === undefined) return yield* Effect.die(new Error(`no login ${id}`));
    return row;
  });

/** Прямая правка строки попытки — симулирует то, что обычно делают RPC-обработчики (не эта задача)
 * или прежний процесс оркестратора (перезапуск). */
const updateLoginRaw = (id: string, values: Partial<typeof epicLogins.$inferInsert>) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.update(epicLogins).set(values).where(eq(epicLogins.id, id));
  });

const seedAccount = (
  userId: string,
  accountId: string,
  overrides: Partial<typeof epicAccounts.$inferInsert> = {},
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(epicAccounts).values({
      userId,
      accountId,
      displayName: `${userId}-display`,
      sealed: "placeholder",
      refreshExpiresAt: new Date(Date.now() + 3_600_000),
      state: "ok",
      ...overrides,
    });
  });

const accountRow = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(epicAccounts).where(eq(epicAccounts.userId, userId));
    if (row === undefined) return yield* Effect.die(new Error(`no account ${userId}`));
    return row;
  });

/** Прямая правка строки аккаунта — здесь используется, чтобы отодвинуть `syncRequestedAt` в
 * прошлое без настоящего продвижения `TestClock` на 30 минут: раннер в тестах тикает каждые
 * 20 мс виртуального времени, и `adjust("30 minutes")` прогнал бы ~90 000 тиков с настоящими
 * обращениями к БД в каждом — реального времени на это ушло бы заметно больше разумного таймаута. */
const updateAccountRaw = (userId: string, values: Partial<typeof epicAccounts.$inferInsert>) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.update(epicAccounts).set(values).where(eq(epicAccounts.userId, userId));
  });

/** Новый отзыв в очереди; возвращает его `id`. */
const insertRevocation = (userId: string, accountId: string, sealed: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .insert(epicRevocations)
      .values({ userId, accountId, sealed })
      .returning({ id: epicRevocations.id });
    return row!.id;
  });

const revocationExists = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db.select().from(epicRevocations).where(eq(epicRevocations.id, id));
    return row !== undefined;
  });

/** Число вызовов метода `name` фейка с первым аргументом — `Redacted`-значением `value` (например,
 * чтобы различить вызов `refresh` для разных пользователей по их refresh-токену). */
const callsWithToken = (fake: ReturnType<typeof makeFakeEpicClient>, name: string, value: string): number =>
  fake.calls.filter(
    (call) => call.name === name && Redacted.value(call.args[0] as Redacted.Redacted<string>) === value,
  ).length;

describe("EpicRunner", () => {
  it("pending login becomes waiting with user code and verify url, then done and linked", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () => Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => Effect.succeed(Redacted.make("switch-access-1")),
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-1")),
      launcherTokens: () => Effect.succeed(tokenSet({ accountId: "epic-u1" })),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const waiting = yield* waitFor(loginRow(loginId), (row) => row.state !== "pending", "waiting pickup");
        expect(waiting.state).toBe("waiting");
        expect(waiting.userCode).toBe("USER-CODE");
        expect(waiting.verifyUrl).toBe("https://epicgames.com/activate");
        expect(waiting.expiresAt).not.toBeNull();

        // interval(1 c), но не меньше MIN_POLL_INTERVAL (5 c) — первый опрос через 5 секунд.
        yield* TestClock.adjust("5 seconds");
        const done = yield* waitFor(loginRow(loginId), (row) => row.state !== "waiting", "login outcome");
        expect(done.state).toBe("done");
        expect(done.reason).toBeNull();

        const account = yield* waitFor(
          accountRow("u1"),
          (row) => row.syncRequestedAt !== null,
          "linked account",
        );
        expect(account.state).toBe("ok");

        const killCalls = fake.calls.filter((call) => call.name === "killSession");
        expect(killCalls).toHaveLength(1);
        // Закрывается сессия токена Switch (результат опроса), а не токена лаунчера.
        expect(Redacted.value(killCalls[0]!.args[0] as Redacted.Redacted<string>)).toBe("switch-access-1");
      }),
      fake.layer,
    );
  });

  it("expired device code marks attempt expired", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () => Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () =>
        Effect.fail(new EpicError({ kind: "expired", status: 400, errorCode: "errors.com.epicgames.not_found" })),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(loginRow(loginId), (row) => row.state !== "pending", "waiting pickup");

        yield* TestClock.adjust("5 seconds");
        const row = yield* waitFor(loginRow(loginId), (row2) => row2.state !== "waiting", "login outcome");
        expect(row.state).toBe("expired");
        expect(row.reason).toBeNull();
      }),
      fake.layer,
    );
  });

  it("cancel during waiting stops polling", async () => {
    // `pollDeviceCode` намеренно не подменён: любой вызов после отмены упадёт дефектом «не
    // подставлен» — это и есть проверка «новых запросов опроса нет» на уровне самого вызова.
    const fake = makeFakeEpicClient({
      switchClientToken: () => Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(loginRow(loginId), (row) => row.state !== "pending", "waiting pickup");

        yield* updateLoginRaw(loginId, { state: "cancelled" });
        // Дальше времени больше, чем нужно было бы на один и даже два опроса — опроса не будет.
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("10 seconds");
        yield* Effect.promise(() => Bun.sleep(30));

        const row = yield* loginRow(loginId);
        expect(row.state).toBe("cancelled");
        expect(fake.calls.filter((call) => call.name === "pollDeviceCode")).toHaveLength(0);
      }),
      fake.layer,
    );
  });

  it("account of another user → failed with epicAccountTakenReason", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () => Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => Effect.succeed(Redacted.make("switch-access-taken")),
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-taken")),
      launcherTokens: () => Effect.succeed(tokenSet({ accountId: "epic-shared" })),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        // "epic-shared" уже привязан к u2 — попытка u1 привязать его же должна провалиться.
        yield* seedAccount("u2", "epic-shared");
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(loginRow(loginId), (row) => row.state !== "pending", "waiting pickup");

        yield* TestClock.adjust("5 seconds");
        const row = yield* waitFor(loginRow(loginId), (row2) => row2.state !== "waiting", "login outcome");
        expect(row.state).toBe("failed");
        expect(row.reason).toBe(epicAccountTakenReason);
        // Switch-сессия закрывается независимо от итога привязки.
        expect(fake.calls.filter((call) => call.name === "killSession")).toHaveLength(1);
      }),
      fake.layer,
    );
  });

  it("slow_down raises the poll interval by 5 s", async () => {
    let pollCalls = 0;
    const fake = makeFakeEpicClient({
      switchClientToken: () => Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => {
        pollCalls += 1;
        return pollCalls === 1
          ? Effect.fail(new EpicError({ kind: "slowDown", status: 400, errorCode: "errors.com.epicgames.slow_down" }))
          : Effect.succeed(Redacted.make("switch-access-slow"));
      },
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-slow")),
      launcherTokens: () => Effect.succeed(tokenSet({ accountId: "epic-slow" })),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(loginRow(loginId), (row) => row.state !== "pending", "waiting pickup");

        // Первый опрос — через 5 c (floor), отвечает slow_down: интервал растёт до 10 c.
        yield* TestClock.adjust("5 seconds");
        yield* waitFor(Effect.sync(() => pollCalls), (n) => n >= 1, "first poll");
        expect((yield* loginRow(loginId)).state).toBe("waiting");
        expect(pollCalls).toBe(1);

        // Прошло ещё 9 c из требуемых 10 — второй опрос пока не наступил.
        yield* TestClock.adjust("9 seconds");
        yield* Effect.promise(() => Bun.sleep(30));
        expect((yield* loginRow(loginId)).state).toBe("waiting");
        expect(pollCalls).toBe(1);

        // Добор до полных 10 c — второй опрос, на этот раз успешный.
        yield* TestClock.adjust("1 seconds");
        yield* waitFor(Effect.sync(() => pollCalls), (n) => n >= 2, "second poll");
        const row = yield* waitFor(loginRow(loginId), (row2) => row2.state !== "waiting", "login outcome");
        expect(row.state).toBe("done");
        expect(pollCalls).toBe(2);
      }),
      fake.layer,
    );
  });

  it("restart marks waiting attempts failed", async () => {
    const fake = makeFakeEpicClient({});
    await run(
      Effect.gen(function* () {
        // Строка "waiting" без начатого в этом процессе fiber'а — как после перезапуска
        // оркестратора (Review Focus 1): device_code прежнего процесса потерян.
        const loginId = yield* insertLogin("u1");
        yield* updateLoginRaw(loginId, {
          state: "waiting",
          userCode: "OLD-CODE",
          verifyUrl: "https://epicgames.com/activate",
          expiresAt: new Date(Date.now() + 600_000),
        });

        yield* startRunner();

        const row = yield* loginRow(loginId);
        expect(row.state).toBe("failed");
        expect(row.reason).toBe(epicLoginRetryReason);
        expect(fake.calls).toHaveLength(0);
      }),
      fake.layer,
    );
  });

  it("disabled: pending fails with epicDisabledReason and no HTTP request is made", async () => {
    const fake = makeFakeEpicClient({});
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: false });
        const loginId = yield* insertLogin("u1");
        yield* seedAccount("u2", "epic-u2-disabled", { syncRequestedAt: new Date() });
        const revocationId = yield* insertRevocation("u2", "epic-u2-disabled", "sealed-placeholder");

        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const login = yield* waitFor(loginRow(loginId), (row) => row.state !== "pending", "disabled failure");
        expect(login.state).toBe("failed");
        expect(login.reason).toBe(epicDisabledReason);

        const account = yield* accountRow("u2");
        expect(account.syncedAt).toBeNull();
        expect(account.syncError).toBeNull();

        expect(yield* revocationExists(revocationId)).toBe(true);
        expect(fake.calls).toHaveLength(0);
      }),
      fake.layer,
    );
  });

  it("sync request is processed once; rate limited sync is retried after 30 min, not every tick", async () => {
    const fake = makeFakeEpicClient({
      refresh: (token) => {
        const value = Redacted.value(token);
        if (value === "refresh-u1")
          return Effect.succeed(tokenSet({ accessToken: Redacted.make("access-u1"), accountId: "epic-u1" }));
        if (value === "refresh-u2")
          return Effect.succeed(tokenSet({ accessToken: Redacted.make("access-u2"), accountId: "epic-u2" }));
        return Effect.die(new Error("unexpected refresh token"));
      },
      assets: (token) => {
        const value = Redacted.value(token);
        if (value === "access-u1") return Effect.succeed([]);
        if (value === "access-u2")
          return Effect.fail(new EpicError({ kind: "rateLimited", status: 429, errorCode: null }));
        return Effect.die(new Error("unexpected access token"));
      },
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const start = yield* Clock.currentTimeMillis;
        yield* seedAccount("u1", "epic-u1", {
          sealed: sealRefreshToken("u1", "epic-u1", "refresh-u1"),
          syncRequestedAt: new Date(start - 1_000),
        });
        yield* seedAccount("u2", "epic-u2", {
          sealed: sealRefreshToken("u2", "epic-u2", "refresh-u2"),
          syncRequestedAt: new Date(start - 1_000),
        });

        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const u1Row = yield* waitFor(accountRow("u1"), (row) => row.syncedAt !== null, "u1 synced");
        expect(u1Row.syncRequestedAt).toBeNull();
        expect(u1Row.syncError).toBeNull();

        const u2First = yield* waitFor(accountRow("u2"), (row) => row.syncError !== null, "u2 rate limited");
        expect(u2First.syncError).toBe("rateLimited");
        expect(u2First.syncRequestedAt).not.toBeNull();
        const retryAtMs = u2First.syncRequestedAt!.getTime();
        expect(retryAtMs).toBeGreaterThan(start + 29 * 60_000);
        expect(callsWithToken(fake, "refresh", "refresh-u2")).toBe(1);

        // Несколько тиков подряд, пока отсрочка (30 мин) не истекла — повторной попытки нет.
        yield* TestClock.adjust("100 millis");
        yield* Effect.promise(() => Bun.sleep(30));
        const u2Still = yield* accountRow("u2");
        expect(u2Still.syncRequestedAt?.getTime()).toBe(retryAtMs);
        expect(callsWithToken(fake, "refresh", "refresh-u2")).toBe(1);

        // Отсрочка истекла — следующий тик подхватывает синхронизацию снова. Саму отсрочку не
        // продвигаем через TestClock (раннер тикает каждые 20 мс виртуального времени, это были
        // бы десятки тысяч настоящих обращений к БД) — отодвигаем срок напрямую в строке, в
        // прошлое относительно текущего (виртуального) времени. Access-токен u2 уже в кэше
        // `EpicTokens` (не просрочен) — повторная синхронизация не зовёт `refresh` снова, только
        // `assets` тем же токеном.
        const nowMs = yield* Clock.currentTimeMillis;
        yield* updateAccountRaw("u2", { syncRequestedAt: new Date(nowMs - 1_000) });
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          Effect.sync(() => callsWithToken(fake, "assets", "access-u2")),
          (n) => n >= 2,
          "u2 retried",
        );
        expect(callsWithToken(fake, "refresh", "refresh-u2")).toBe(1);
      }),
      fake.layer,
    );
  });

  it("revocation kills session and deletes the row; unavailable keeps it", async () => {
    const fake = makeFakeEpicClient({
      refresh: (token) => {
        const value = Redacted.value(token);
        if (value === "refresh-u1-rev") return Effect.succeed(tokenSet({ accessToken: Redacted.make("access-u1-rev") }));
        if (value === "refresh-u2-rev")
          return Effect.fail(new EpicError({ kind: "network", status: null, errorCode: null }));
        return Effect.die(new Error("unexpected refresh token"));
      },
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const okId = yield* insertRevocation(
          "u1",
          "epic-u1-rev",
          sealRefreshToken("u1", "epic-u1-rev", "refresh-u1-rev"),
        );
        const unavailableId = yield* insertRevocation(
          "u2",
          "epic-u2-rev",
          sealRefreshToken("u2", "epic-u2-rev", "refresh-u2-rev"),
        );

        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        yield* waitFor(revocationExists(okId), (exists) => !exists, "u1 revocation deleted");
        expect(yield* revocationExists(unavailableId)).toBe(true);
        expect(fake.calls.filter((call) => call.name === "killSession")).toHaveLength(1);
      }),
      fake.layer,
    );
  });
});
