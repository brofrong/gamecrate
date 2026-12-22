// Фоновый цикл Epic Games Store: попытки привязки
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
import {
  Db,
  epicAccounts,
  epicLogins,
  epicRevocations,
  saveEgsSettings,
  user,
} from "@cg/db";
import { DbTest } from "@cg/db/test";
import {
  epicAccountTakenReason,
  epicDisabledReason,
  epicLoginRetryReason,
  isEpicCorrectiveActionReason,
} from "@cg/rpc";
import { eq } from "drizzle-orm";
import {
  Clock,
  Effect,
  Layer,
  Logger,
  Redacted,
  References,
  type Scope,
} from "effect";
import { TestClock } from "effect/testing";
import {
  EpicClient,
  EpicError,
  type EpicTokenSet,
} from "../../src/epic/EpicClient";
import { EpicRunner, MAX_ACTIVE_LOGINS } from "../../src/epic/EpicRunner";
import { EpicTokens } from "../../src/epic/EpicTokens";
import { open, seal } from "../../src/Sealed";
import { makeFakeEpicClient } from "./fakeEpicClient";
import { testSeedKeyBytes } from "../seedKey";

/** Привязка шифротекста — ровно как в `EpicTokens.ts` (не экспортируется оттуда, воспроизводим). */
const aadOf = (userId: string, accountId: string) =>
  JSON.stringify([userId, accountId]);

const sealRefreshToken = (
  userId: string,
  accountId: string,
  refreshToken: string,
) =>
  seal(
    testSeedKeyBytes,
    aadOf(userId, accountId),
    JSON.stringify({ refreshToken }),
  );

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
const run = <A, E>(
  body: Effect.Effect<A, E, Env>,
  clientLayer: Layer.Layer<EpicClient>,
) =>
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
const startRunner = () =>
  Layer.build(EpicRunner.layerWith({ interval: "20 millis" }));

/** Ждёт условие, на каждой непройденной попытке понемногу продвигая и `TestClock` (20 мс — тик
 * раннера в тестах), и настоящее время (не дольше ~6 c всего): один большой `TestClock.adjust`
 * перед `waitFor`, рассчитанный на то, чтобы разбудить сон фонового fiber'а, может случиться до
 * того, как этот fiber успел этот сон зарегистрировать (он сначала пишет строку в Postgres —
 * настоящий async — и только потом вызывает `Effect.sleep`); тогда сон считает себя от уже
 * продвинутого времени, и штатного продвижения не хватает, чтобы его разбудить. Маленький шаг
 * на каждой итерации эту гонку обходит: даже если первые шаги происходят до регистрации сна
 * (впустую), цикл просто продолжает добавлять время на
 * следующих попытках, пока условие не выполнится. Шаг не делается, если условие уже выполнено —
 * это не портит тесты, которые ожидают точных границ интервалов. */
const waitFor = <A, E, R>(
  read: Effect.Effect<A, E, R>,
  done: (value: A) => boolean,
  what = "condition",
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    for (let i = 0; i < 300; i++) {
      const value = yield* read;
      if (done(value)) return value;
      yield* TestClock.adjust("20 millis");
      // Postgres на загруженном CI-раннере отвечает медленно: дальше ждём дольше, часы идут так же.
      yield* Effect.promise(() => Bun.sleep(i < 100 ? 5 : 25));
    }
    return yield* Effect.die(new Error(`timed out waiting for ${what}`));
  });

const seedUser = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(user).values({
      id,
      name: id,
      email: `${id}@example.invalid`,
      emailVerified: true,
    });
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
    const [row] = yield* db
      .select()
      .from(epicLogins)
      .where(eq(epicLogins.id, id));
    if (row === undefined)
      return yield* Effect.die(new Error(`no login ${id}`));
    return row;
  });

/** Прямая правка строки попытки — симулирует то, что обычно делают RPC-обработчики api
 * или прежний процесс оркестратора (перезапуск). */
const updateLoginRaw = (
  id: string,
  values: Partial<typeof epicLogins.$inferInsert>,
) =>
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
    const [row] = yield* db
      .select()
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    if (row === undefined)
      return yield* Effect.die(new Error(`no account ${userId}`));
    return row;
  });

/** Прямая правка строки аккаунта — здесь используется, чтобы отодвинуть `syncRequestedAt` в
 * прошлое без настоящего продвижения `TestClock` на 30 минут: раннер в тестах тикает каждые
 * 20 мс виртуального времени, и `adjust("30 minutes")` прогнал бы ~90 000 тиков с настоящими
 * обращениями к БД в каждом — реального времени на это ушло бы заметно больше разумного таймаута. */
const updateAccountRaw = (
  userId: string,
  values: Partial<typeof epicAccounts.$inferInsert>,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set(values)
      .where(eq(epicAccounts.userId, userId));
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
    const [row] = yield* db
      .select()
      .from(epicRevocations)
      .where(eq(epicRevocations.id, id));
    return row !== undefined;
  });

const revocationRow = (id: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(epicRevocations)
      .where(eq(epicRevocations.id, id));
    if (row === undefined)
      return yield* Effect.die(new Error(`no revocation ${id}`));
    return row;
  });

/** Прямая правка `retry_at` — как `updateAccountRaw` для `syncRequestedAt`: отодвигает отсрочку в
 * прошлое без настоящего продвижения `TestClock` на 30 минут. */
const updateRevocationRaw = (
  id: string,
  values: Partial<typeof epicRevocations.$inferInsert>,
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicRevocations)
      .set(values)
      .where(eq(epicRevocations.id, id));
  });

/** Все отзывы пользователя в очереди. */
const revocationsOf = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .select()
      .from(epicRevocations)
      .where(eq(epicRevocations.userId, userId));
  });

/** Вход по коду устройства, который сразу проходит: Epic выдаёт `tokens`. */
const instantLogin = (tokens: EpicTokenSet) => ({
  switchClientToken: () => Effect.succeed(Redacted.make("switch-client-token")),
  deviceAuthorization: () => Effect.succeed(deviceAuth()),
  pollDeviceCode: () => Effect.succeed(Redacted.make("switch-access-1")),
  exchangeCode: () => Effect.succeed(Redacted.make("exchange-1")),
  launcherTokens: () => Effect.succeed(tokens),
});

/** Число вызовов метода `name` фейка с первым аргументом — `Redacted`-значением `value` (например,
 * чтобы различить вызов `refresh` для разных пользователей по их refresh-токену). */
const callsWithToken = (
  fake: ReturnType<typeof makeFakeEpicClient>,
  name: string,
  value: string,
): number =>
  fake.calls.filter(
    (call) =>
      call.name === name &&
      Redacted.value(call.args[0] as Redacted.Redacted<string>) === value,
  ).length;

/**
 * Раннер, чьи предупреждения (и выше) пишутся в `logged` как `[сообщение, поля]` — fiber'ы
 * попыток наследуют логгер от построения слоя.
 */
const startRunnerLogged = (logged: Array<unknown>) =>
  startRunner().pipe(
    Effect.provide(
      Logger.layer([
        Logger.make(({ message }) => {
          logged.push(message);
        }),
      ]),
    ),
    Effect.provideService(References.MinimumLogLevel, "Warn"),
  );

/** Значения, которых не должно быть в логах привязки (токены, коды устройства/обмена/игрока). */
const linkSecrets = [
  "switch-client-token",
  "device-code",
  "USER-CODE",
  "switch-access-1",
  "exchange-1",
  "launcher-access",
  "launcher-refresh",
];

/** Предупреждения «Epic link failed» из `logged` — только их поля. */
const linkFailures = (logged: Array<unknown>) =>
  logged.flatMap((message) =>
    Array.isArray(message) && message[0] === "Epic link failed"
      ? [message[1]]
      : [],
  );

describe("EpicRunner", () => {
  it("pending login becomes waiting with user code and verify url, then done and linked", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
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

        const waiting = yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );
        expect(waiting.state).toBe("waiting");
        expect(waiting.userCode).toBe("USER-CODE");
        expect(waiting.verifyUrl).toBe("https://epicgames.com/activate");
        expect(waiting.expiresAt).not.toBeNull();

        // interval(1 c), но не меньше MIN_POLL_INTERVAL (5 c) — первый опрос через 5 секунд.
        // Продвижение времени не делаем одним большим `adjust` перед `waitFor` (гонка с
        // регистрацией сна в фоновом fiber'е) — `waitFor` сам продвигает
        // `TestClock` маленькими шагами на каждой непройденной попытке.
        const done = yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "waiting",
          "login outcome",
        );
        expect(done.state).toBe("done");
        expect(done.reason).toBeNull();

        const account = yield* waitFor(
          accountRow("u1"),
          (row) => row.syncRequestedAt !== null,
          "linked account",
        );
        expect(account.state).toBe("ok");

        const killCalls = fake.calls.filter(
          (call) => call.name === "killSession",
        );
        expect(killCalls).toHaveLength(1);
        // Закрывается сессия токена Switch (результат опроса), а не токена лаунчера.
        expect(
          Redacted.value(killCalls[0]!.args[0] as Redacted.Redacted<string>),
        ).toBe("switch-access-1");
      }),
      fake.layer,
    );
  });

  it("expired device code marks attempt expired", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () =>
        Effect.fail(
          new EpicError({
            kind: "expired",
            status: 400,
            errorCode: "errors.com.epicgames.not_found",
          }),
        ),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );

        // `waitFor` продвигает `TestClock` сам — без отдельного `adjust`.
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "waiting",
          "login outcome",
        );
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
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );

        yield* updateLoginRaw(loginId, { state: "cancelled" });
        // Дальше времени больше, чем нужно было бы на один и даже два опроса — опроса не будет.
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("10 seconds");
        yield* Effect.promise(() => Bun.sleep(30));

        const row = yield* loginRow(loginId);
        expect(row.state).toBe("cancelled");
        expect(
          fake.calls.filter((call) => call.name === "pollDeviceCode"),
        ).toHaveLength(0);
      }),
      fake.layer,
    );
  });

  it("account of another user → failed with epicAccountTakenReason", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () =>
        Effect.succeed(Redacted.make("switch-access-taken")),
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-taken")),
      launcherTokens: () =>
        Effect.succeed(tokenSet({ accountId: "epic-shared" })),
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
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );

        // `waitFor` продвигает `TestClock` сам — без отдельного `adjust`.
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "waiting",
          "login outcome",
        );
        expect(row.state).toBe("failed");
        expect(row.reason).toBe(epicAccountTakenReason);
        // Switch-сессия закрывается независимо от итога привязки.
        expect(
          fake.calls.filter((call) => call.name === "killSession"),
        ).toHaveLength(1);
      }),
      fake.layer,
    );
  });

  it("corrective_action_required on launcherTokens → failed with what Epic asks, logged", async () => {
    const logged: Array<unknown> = [];
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => Effect.succeed(Redacted.make("switch-access-1")),
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-1")),
      launcherTokens: () =>
        Effect.fail(
          new EpicError({
            kind: "http",
            status: 400,
            errorCode: "errors.com.epicgames.oauth.corrective_action_required",
            errorMessage: "Corrective action is required to continue.",
            correctiveAction: "PRIVACY_POLICY_ACCEPTANCE",
          }),
        ),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunnerLogged(logged);
        yield* TestClock.adjust("20 millis");
        const row = yield* waitFor(
          loginRow(loginId),
          (r) => r.state === "failed",
          "login outcome",
        );
        expect(row.reason).toBe(
          "Epic Games просит принять политику конфиденциальности",
        );
        expect(isEpicCorrectiveActionReason(row.reason!)).toBe(true);
        expect(linkFailures(logged)).toEqual([
          {
            step: "launcherTokens",
            errorTag: "EpicError",
            errorKind: "http",
            status: 400,
            errorCode: "errors.com.epicgames.oauth.corrective_action_required",
            errorMessage: "Corrective action is required to continue.",
            correctiveAction: "PRIVACY_POLICY_ACCEPTANCE",
          },
        ]);
        expect(
          fake.calls.filter((call) => call.name === "killSession"),
        ).toHaveLength(1);
      }),
      fake.layer,
    );
  });

  it("slow_down raises the poll interval by 5 s", async () => {
    let pollCalls = 0;
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => {
        pollCalls += 1;
        return pollCalls === 1
          ? Effect.fail(
              new EpicError({
                kind: "slowDown",
                status: 400,
                errorCode: "errors.com.epicgames.slow_down",
              }),
            )
          : Effect.succeed(Redacted.make("switch-access-slow"));
      },
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-slow")),
      launcherTokens: () =>
        Effect.succeed(tokenSet({ accountId: "epic-slow" })),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );

        // Первый опрос — через 5 c (floor), отвечает slow_down: интервал растёт до 10 c.
        // `waitFor` продвигает `TestClock` сам — без отдельного `adjust`
        // перед ним, чтобы не обогнать регистрацию сна в фоновом fiber'е.
        yield* waitFor(
          Effect.sync(() => pollCalls),
          (n) => n >= 1,
          "first poll",
        );
        expect((yield* loginRow(loginId)).state).toBe("waiting");
        expect(pollCalls).toBe(1);

        // Прошло ещё 9 c из требуемых 10 — второй опрос пока не наступил.
        yield* TestClock.adjust("9 seconds");
        yield* Effect.promise(() => Bun.sleep(30));
        expect((yield* loginRow(loginId)).state).toBe("waiting");
        expect(pollCalls).toBe(1);

        // Добор до полных 10 c — второй опрос, на этот раз успешный.
        yield* TestClock.adjust("1 seconds");
        yield* waitFor(
          Effect.sync(() => pollCalls),
          (n) => n >= 2,
          "second poll",
        );
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "waiting",
          "login outcome",
        );
        expect(row.state).toBe("done");
        expect(pollCalls).toBe(2);
      }),
      fake.layer,
    );
  });

  it("rate limited (429) during poll raises the interval like slow_down, not failed", async () => {
    // `rateLimited` (429) во время опроса кода устройства — не провал, а
    // тот же +5 c к интервалу, что и `slowDown`, ограниченный `expiresAt` опроса (как и сам
    // слоу-даун — expiresAt здесь заведомо далёкий, 600 c по умолчанию в `deviceAuth()`).
    let pollCalls = 0;
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => {
        pollCalls += 1;
        return pollCalls === 1
          ? Effect.fail(
              new EpicError({
                kind: "rateLimited",
                status: 429,
                errorCode: null,
              }),
            )
          : Effect.succeed(Redacted.make("switch-access-ratelimited"));
      },
      exchangeCode: () => Effect.succeed(Redacted.make("exchange-ratelimited")),
      launcherTokens: () =>
        Effect.succeed(tokenSet({ accountId: "epic-ratelimited" })),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );

        // Первый опрос — через 5 c (floor), отвечает 429: интервал растёт до 10 c, строка
        // остаётся "waiting" (не "failed").
        yield* waitFor(
          Effect.sync(() => pollCalls),
          (n) => n >= 1,
          "first poll",
        );
        expect((yield* loginRow(loginId)).state).toBe("waiting");
        expect(pollCalls).toBe(1);

        // Прошло ещё 9 c из требуемых 10 — второй опрос пока не наступил.
        yield* TestClock.adjust("9 seconds");
        yield* Effect.promise(() => Bun.sleep(30));
        expect((yield* loginRow(loginId)).state).toBe("waiting");
        expect(pollCalls).toBe(1);

        // Добор до полных 10 c — второй опрос, на этот раз успешный, попытка завершается.
        yield* TestClock.adjust("1 seconds");
        yield* waitFor(
          Effect.sync(() => pollCalls),
          (n) => n >= 2,
          "second poll",
        );
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "waiting",
          "login outcome",
        );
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
        // оркестратора: device_code прежнего процесса потерян.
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
        yield* seedAccount("u2", "epic-u2-disabled", {
          syncRequestedAt: new Date(),
        });
        const revocationId = yield* insertRevocation(
          "u2",
          "epic-u2-disabled",
          "sealed-placeholder",
        );

        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const login = yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "disabled failure",
        );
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

  it("kill switch interrupts an in-flight login fiber, makes no further requests", async () => {
    // `pollFor` сначала спит `MIN_POLL_INTERVAL` (виртуальных 5 с) и только потом звонит
    // `pollDeviceCode`: если выключить магазин раньше, fiber не дойдёт до опроса, и отсутствие
    // вызовов было бы верно и без `Fiber.interruptAll`/карты `active` — тест бы не мог упасть.
    // Поэтому `pollDeviceCode` блокируется (`Effect.never`, как зависший HTTP-запрос) и помечает
    // прерывание (`Effect.onInterrupt`); тест ждёт, пока fiber войдёт в этот вызов, и только тогда
    // выключает магазин. Без `Fiber.interruptAll` тест падает (проверено вручную): `interrupted`
    // остаётся 0, строка не становится `failed`, и `waitFor` на "disabled failure" падает по таймауту.
    let interrupted = 0;
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () =>
        Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted++;
            }),
          ),
        ),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "waiting pickup",
        );
        expect((yield* loginRow(loginId)).state).toBe("waiting");

        // Доводим виртуальные часы до первого опроса (`MIN_POLL_INTERVAL` = 5 с) — `waitFor` сам
        // продвигает время мелкими шагами, пока fiber не окажется внутри блокирующегося
        // `pollDeviceCode` (его единственный вызов уже произошёл, сам вызов не вернётся).
        yield* waitFor(
          Effect.sync(
            () =>
              fake.calls.filter((call) => call.name === "pollDeviceCode")
                .length,
          ),
          (n) => n >= 1,
          "poll in flight",
        );
        expect((yield* loginRow(loginId)).state).toBe("waiting");

        yield* saveEgsSettings({ enabled: false });
        yield* TestClock.adjust("20 millis");
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "waiting",
          "disabled failure",
        );
        expect(row.state).toBe("failed");
        expect(row.reason).toBe(epicDisabledReason);
        expect(interrupted).toBeGreaterThanOrEqual(1);

        // Настоящий запас времени сверх того, что уже прошло в `waitFor`: если бы прерывание не
        // добралось до обмена кода/закрытия сессии каким-то другим путём, у него было бы время
        // проявиться здесь.
        yield* Effect.promise(() => Bun.sleep(30));
        expect(
          fake.calls.filter((call) => call.name === "pollDeviceCode"),
        ).toHaveLength(1);
        expect(
          fake.calls.filter((call) => call.name === "exchangeCode"),
        ).toHaveLength(0);
        expect(
          fake.calls.filter((call) => call.name === "launcherTokens"),
        ).toHaveLength(0);
        expect(
          fake.calls.filter((call) => call.name === "killSession"),
        ).toHaveLength(0);
      }),
      fake.layer,
    );
  });

  it("caps active logins at MAX_ACTIVE_LOGINS; the 21st stays pending", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const ids: Array<string> = [];
        for (let i = 0; i < MAX_ACTIVE_LOGINS + 1; i++)
          ids.push(yield* insertLogin("u1"));

        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          Effect.forEach(ids, loginRow),
          (rows) =>
            rows.filter((row) => row.state === "waiting").length >=
            MAX_ACTIVE_LOGINS,
          "cap reached",
        );

        const rows = yield* Effect.forEach(ids, loginRow);
        expect(rows.filter((row) => row.state === "waiting")).toHaveLength(
          MAX_ACTIVE_LOGINS,
        );
        expect(rows.filter((row) => row.state === "pending")).toHaveLength(1);
      }),
      fake.layer,
    );
  });

  it("switchClientToken failure fails the attempt with epicLoginRetryReason", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.fail(
          new EpicError({ kind: "network", status: null, errorCode: null }),
        ),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "pending",
          "attempt outcome",
        );
        expect(row.state).toBe("failed");
        expect(row.reason).toBe(epicLoginRetryReason);
      }),
      fake.layer,
    );
  });

  it("deviceAuthorization failure fails the attempt with epicLoginRetryReason", async () => {
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () =>
        Effect.fail(
          new EpicError({ kind: "network", status: null, errorCode: null }),
        ),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");
        const row = yield* waitFor(
          loginRow(loginId),
          (row2) => row2.state !== "pending",
          "attempt outcome",
        );
        expect(row.state).toBe("failed");
        expect(row.reason).toBe(epicLoginRetryReason);
      }),
      fake.layer,
    );
  });

  it("switchClientToken failure logs the step, error kind, status and Epic error fields", async () => {
    const logged: Array<unknown> = [];
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.fail(
          new EpicError({
            kind: "http",
            status: 400,
            errorCode: "errors.com.epicgames.common.oauth.invalid_client",
            errorMessage:
              "Sorry the client credentials you are using are invalid",
          }),
        ),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const loginId = yield* insertLogin("u1");
        yield* startRunnerLogged(logged);
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(loginId),
          (row) => row.state !== "pending",
          "attempt outcome",
        );
        expect(linkFailures(logged)).toEqual([
          {
            step: "switchClientToken",
            errorTag: "EpicError",
            errorKind: "http",
            status: 400,
            errorCode: "errors.com.epicgames.common.oauth.invalid_client",
            errorMessage:
              "Sorry the client credentials you are using are invalid",
            correctiveAction: null,
          },
        ]);
      }),
      fake.layer,
    );
  });

  it("deviceAuthorization and poll failures log their step", async () => {
    const logged: Array<unknown> = [];
    let deviceFails = true;
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () =>
        deviceFails
          ? Effect.fail(
              new EpicError({ kind: "network", status: null, errorCode: null }),
            )
          : Effect.succeed(deviceAuth()),
      pollDeviceCode: () =>
        Effect.fail(
          new EpicError({
            kind: "http",
            status: 503,
            errorCode: null,
            errorMessage: null,
          }),
        ),
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const first = yield* insertLogin("u1");
        yield* startRunnerLogged(logged);
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(first),
          (row) => row.state !== "pending",
          "first outcome",
        );
        deviceFails = false;
        const second = yield* insertLogin("u2");
        yield* waitFor(
          loginRow(second),
          (row) => row.state === "failed",
          "second outcome",
        );
        expect(linkFailures(logged)).toEqual([
          {
            step: "deviceAuthorization",
            errorTag: "EpicError",
            errorKind: "network",
            status: null,
            errorCode: null,
            errorMessage: null,
            correctiveAction: null,
          },
          {
            step: "pollDeviceCode",
            errorTag: "EpicError",
            errorKind: "http",
            status: 503,
            errorCode: null,
            errorMessage: null,
            correctiveAction: null,
          },
        ]);
        const text = JSON.stringify(logged);
        for (const secret of linkSecrets) expect(text).not.toContain(secret);
      }),
      fake.layer,
    );
  });

  it("exchangeCode and launcherTokens failures log their step and never the tokens", async () => {
    const logged: Array<unknown> = [];
    let exchangeFails = true;
    const fake = makeFakeEpicClient({
      switchClientToken: () =>
        Effect.succeed(Redacted.make("switch-client-token")),
      deviceAuthorization: () => Effect.succeed(deviceAuth()),
      pollDeviceCode: () => Effect.succeed(Redacted.make("switch-access-1")),
      exchangeCode: () =>
        exchangeFails
          ? Effect.fail(
              new EpicError({
                kind: "invalidGrant",
                status: 401,
                errorCode:
                  "errors.com.epicgames.common.authentication.token_verification_failed",
                errorMessage:
                  "Sorry we couldn't validate your token *** Please try with a new token.",
              }),
            )
          : Effect.succeed(Redacted.make("exchange-1")),
      launcherTokens: () =>
        Effect.fail(
          new EpicError({
            kind: "http",
            status: 400,
            errorCode:
              "errors.com.epicgames.account.oauth.exchange_code_not_found",
            errorMessage: "Sorry the exchange code you supplied was not found.",
          }),
        ),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const first = yield* insertLogin("u1");
        yield* startRunnerLogged(logged);
        yield* TestClock.adjust("20 millis");
        yield* waitFor(
          loginRow(first),
          (row) => row.state === "failed",
          "first outcome",
        );
        exchangeFails = false;
        const second = yield* insertLogin("u2");
        yield* waitFor(
          loginRow(second),
          (row) => row.state === "failed",
          "second outcome",
        );
        expect(linkFailures(logged)).toEqual([
          {
            step: "exchangeCode",
            errorTag: "EpicError",
            errorKind: "invalidGrant",
            status: 401,
            errorCode:
              "errors.com.epicgames.common.authentication.token_verification_failed",
            errorMessage:
              "Sorry we couldn't validate your token *** Please try with a new token.",
            correctiveAction: null,
          },
          {
            step: "launcherTokens",
            errorTag: "EpicError",
            errorKind: "http",
            status: 400,
            errorCode:
              "errors.com.epicgames.account.oauth.exchange_code_not_found",
            errorMessage: "Sorry the exchange code you supplied was not found.",
            correctiveAction: null,
          },
        ]);
        const text = JSON.stringify(logged);
        for (const secret of linkSecrets) expect(text).not.toContain(secret);
      }),
      fake.layer,
    );
  });

  it("sync request is processed once; rate limited sync is retried after 30 min, not every tick", async () => {
    const fake = makeFakeEpicClient({
      refresh: (token) => {
        const value = Redacted.value(token);
        if (value === "refresh-u1")
          return Effect.succeed(
            tokenSet({
              accessToken: Redacted.make("access-u1"),
              accountId: "epic-u1",
            }),
          );
        if (value === "refresh-u2")
          return Effect.succeed(
            tokenSet({
              accessToken: Redacted.make("access-u2"),
              accountId: "epic-u2",
            }),
          );
        return Effect.die(new Error("unexpected refresh token"));
      },
      assets: (token) => {
        const value = Redacted.value(token);
        if (value === "access-u1") return Effect.succeed([]);
        if (value === "access-u2")
          return Effect.fail(
            new EpicError({
              kind: "rateLimited",
              status: 429,
              errorCode: null,
            }),
          );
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

        const u1Row = yield* waitFor(
          accountRow("u1"),
          (row) => row.syncedAt !== null,
          "u1 synced",
        );
        expect(u1Row.syncRequestedAt).toBeNull();
        expect(u1Row.syncError).toBeNull();

        const u2First = yield* waitFor(
          accountRow("u2"),
          (row) => row.syncError !== null,
          "u2 rate limited",
        );
        expect(u2First.syncError).toBe("rateLimited");
        expect(u2First.syncRequestedAt).not.toBeNull();
        const retryAtMs = u2First.syncRequestedAt!.getTime();
        expect(retryAtMs).toBeGreaterThan(start + 29 * 60_000);
        expect(callsWithToken(fake, "refresh", "refresh-u2")).toBe(1);

        // Несколько тиков подряд (раннер тикает каждые 20 мс), пока отсрочка (30 мин) не истекла
        // — повторной попытки нет. Маленькими шагами с настоящими паузами между ними, а не одним
        // большим `adjust`: один большой скачок продвигает виртуальное время сразу до конца окна,
        // а фоновый цикл успевает реально выполнить после него не больше одного тика — следующий
        // перерегистрируется уже от нового (уже продвинутого) времени и не окажется «ранее»
        // (та же гонка, что обходит `waitFor`).
        for (let i = 0; i < 5; i++) {
          yield* TestClock.adjust("20 millis");
          yield* Effect.promise(() => Bun.sleep(10));
        }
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
        yield* updateAccountRaw("u2", {
          syncRequestedAt: new Date(nowMs - 1_000),
        });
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
        if (value === "refresh-u1-rev")
          return Effect.succeed(
            tokenSet({ accessToken: Redacted.make("access-u1-rev") }),
          );
        if (value === "refresh-u2-rev")
          return Effect.fail(
            new EpicError({ kind: "network", status: null, errorCode: null }),
          );
        return Effect.die(new Error("unexpected refresh token"));
      },
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const start = yield* Clock.currentTimeMillis;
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

        yield* waitFor(
          revocationExists(okId),
          (exists) => !exists,
          "u1 revocation deleted",
        );
        const unavailable = yield* waitFor(
          revocationRow(unavailableId),
          (row) => row.retryAt !== null,
          "unavailable backed off",
        );
        expect(unavailable.retryAt!.getTime()).toBeGreaterThan(
          start + 29 * 60_000,
        );
        expect(
          fake.calls.filter((call) => call.name === "killSession"),
        ).toHaveLength(1);
      }),
      fake.layer,
    );
  });

  it("revocation backoff: a failed revocation waits for retry_at without blocking a newer one", async () => {
    // Любая неудача отзыва (сеть/5xx/429 — внутри `EpicTokens.revoke`
    // `invalidGrant` уже превращён в успех и сюда не доходит) откладывает повтор на
    // `SYNC_RETRY_AFTER` (30 мин), а не повторяется каждый тик; `EpicRepo.revocations` берёт
    // только строки с `retryAt === null` или уже прошедшим — более новая запись, пришедшая
    // позже отложенной старой, при этом не блокируется её отсрочкой.
    const fake = makeFakeEpicClient({
      refresh: (token) => {
        const value = Redacted.value(token);
        if (value === "refresh-old")
          return Effect.fail(
            new EpicError({ kind: "network", status: null, errorCode: null }),
          );
        if (value === "refresh-new")
          return Effect.succeed(
            tokenSet({ accessToken: Redacted.make("access-new") }),
          );
        return Effect.die(new Error("unexpected refresh token"));
      },
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const start = yield* Clock.currentTimeMillis;
        const oldId = yield* insertRevocation(
          "u-old",
          "epic-old",
          sealRefreshToken("u-old", "epic-old", "refresh-old"),
        );

        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const oldRow = yield* waitFor(
          revocationRow(oldId),
          (row) => row.retryAt !== null,
          "old backed off",
        );
        expect(oldRow.retryAt!.getTime()).toBeGreaterThan(start + 29 * 60_000);
        expect(callsWithToken(fake, "refresh", "refresh-old")).toBe(1);

        // Более новый отзыв, пришедший после старого, не блокируется его отсрочкой.
        const newId = yield* insertRevocation(
          "u-new",
          "epic-new",
          sealRefreshToken("u-new", "epic-new", "refresh-new"),
        );
        yield* waitFor(
          revocationExists(newId),
          (exists) => !exists,
          "new revocation processed",
        );
        expect(yield* revocationExists(oldId)).toBe(true);

        // Несколько тиков подряд (маленькими шагами с настоящими паузами, см. выше),
        // пока отсрочка старого отзыва не истекла — повторной попытки по нему нет.
        for (let i = 0; i < 5; i++) {
          yield* TestClock.adjust("20 millis");
          yield* Effect.promise(() => Bun.sleep(10));
        }
        expect(callsWithToken(fake, "refresh", "refresh-old")).toBe(1);

        // Отсрочка истекла — следующий тик пробует старый отзыв снова. Саму отсрочку не продвигаем
        // через TestClock на настоящие 30 минут (десятки тысяч тиков) — отодвигаем `retry_at`
        // напрямую в прошлое, как `updateAccountRaw` для синхронизаций.
        const nowMs = yield* Clock.currentTimeMillis;
        yield* updateRevocationRaw(oldId, { retryAt: new Date(nowMs - 1_000) });
        yield* waitFor(
          Effect.sync(() => callsWithToken(fake, "refresh", "refresh-old")),
          (n) => n >= 2,
          "old retried",
        );
      }),
      fake.layer,
    );
  });

  it("relink to another Epic account revokes the previously stored token; the new link stands", async () => {
    const fake = makeFakeEpicClient({
      ...instantLogin(
        tokenSet({
          accountId: "epic-new",
          refreshToken: Redacted.make("refresh-new"),
        }),
      ),
      refresh: (token) =>
        Redacted.value(token) === "refresh-old"
          ? Effect.succeed(
              tokenSet({ accessToken: Redacted.make("access-old") }),
            )
          : Effect.fail(
              new EpicError({ kind: "network", status: null, errorCode: null }),
            ),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        yield* seedAccount("u1", "epic-old", {
          sealed: sealRefreshToken("u1", "epic-old", "refresh-old"),
        });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const done = yield* waitFor(
          loginRow(loginId),
          (row) => row.state === "done" || row.state === "failed",
          "login outcome",
        );
        expect(done.state).toBe("done");
        const account = yield* accountRow("u1");
        expect(account.accountId).toBe("epic-new");
        expect(account.state).toBe("ok");

        // Прежняя сессия убита у Epic тем же путём, что при отвязке (refresh → killSession), и
        // отзыв убран из очереди.
        yield* waitFor(
          Effect.sync(() => callsWithToken(fake, "killSession", "access-old")),
          (n) => n === 1,
          "old session killed",
        );
        yield* waitFor(
          revocationsOf("u1"),
          (rows) => rows.length === 0,
          "revocation done",
        );
      }),
      fake.layer,
    );
  });

  it("relink of the same account: failed revocation of the old token does not fail the link and waits for retry", async () => {
    const oldSealed = sealRefreshToken("u1", "epic-u1", "refresh-old");
    const fake = makeFakeEpicClient({
      ...instantLogin(
        tokenSet({
          accountId: "epic-u1",
          refreshToken: Redacted.make("refresh-new"),
        }),
      ),
      refresh: () =>
        Effect.fail(
          new EpicError({ kind: "network", status: null, errorCode: null }),
        ),
      killSession: () => Effect.void,
    });
    await run(
      Effect.gen(function* () {
        yield* saveEgsSettings({ enabled: true });
        const start = yield* Clock.currentTimeMillis;
        yield* seedAccount("u1", "epic-u1", { sealed: oldSealed });
        const loginId = yield* insertLogin("u1");
        yield* startRunner();
        yield* TestClock.adjust("20 millis");

        const done = yield* waitFor(
          loginRow(loginId),
          (row) => row.state === "done" || row.state === "failed",
          "login outcome",
        );
        expect(done.state).toBe("done");
        const account = yield* accountRow("u1");
        expect(account.state).toBe("ok");
        expect(
          open(testSeedKeyBytes, aadOf("u1", "epic-u1"), account.sealed),
        ).toBe(JSON.stringify({ refreshToken: "refresh-new" }));

        const [revocation, ...rest] = yield* waitFor(
          revocationsOf("u1"),
          (rows) => rows.some((row) => row.retryAt !== null),
          "revocation backed off",
        );
        expect(rest).toEqual([]);
        expect(revocation!.accountId).toBe("epic-u1");
        expect(revocation!.sealed).toBe(oldSealed);
        expect(revocation!.retryAt!.getTime()).toBeGreaterThan(
          start + 29 * 60_000,
        );
        expect(callsWithToken(fake, "refresh", "refresh-old")).toBe(1);
        expect(
          fake.calls.filter((call) => call.name === "killSession"),
        ).toHaveLength(1);
      }),
      fake.layer,
    );
  });
});
