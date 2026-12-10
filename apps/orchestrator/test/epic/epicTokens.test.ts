import { describe, expect, it } from "bun:test";
import { Db, epicAccounts, user } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { eq } from "drizzle-orm";
import {
  Clock,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  type Scope,
} from "effect";
import { TestClock } from "effect/testing";
import {
  EpicClient,
  EpicError,
  type EpicTokenSet,
} from "../../src/epic/EpicClient";
import { EpicTokenError, EpicTokens } from "../../src/epic/EpicTokens";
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

const ACCOUNT_ID = "epic-acc-1";

const tokenSet = (overrides: Partial<EpicTokenSet> = {}): EpicTokenSet => ({
  accessToken: Redacted.make("access-from-link"),
  accessExpiresAt: new Date("2099-01-01T00:00:00Z"),
  refreshToken: Redacted.make("refresh-from-link"),
  refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
  accountId: ACCOUNT_ID,
  displayName: "Player",
  ...overrides,
});

type Env = Db | EpicTokens | EpicClient | Scope.Scope;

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

/** Строка `epic_accounts`, привязанная напрямую (минуя `EpicTokens.link`). */
const seedAccount = (
  userId: string,
  accountId: string,
  refreshToken: string,
  opts?: { readonly state?: "ok" | "relink" },
) =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(epicAccounts).values({
      userId,
      accountId,
      displayName: "Player",
      sealed: sealRefreshToken(userId, accountId, refreshToken),
      refreshExpiresAt: new Date("2099-01-01T00:00:00Z"),
      state: opts?.state ?? "ok",
    });
  });

const accountRow = (userId: string) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    return row;
  });

describe("EpicTokens", () => {
  it("refresh stores the rotated refresh token", () => {
    const client = makeFakeEpicClient({
      refresh: () =>
        Effect.succeed(
          tokenSet({
            accessToken: Redacted.make("fresh-access"),
            accessExpiresAt: new Date("2099-01-01T00:10:00Z"),
            refreshToken: Redacted.make("rotated-refresh"),
            refreshExpiresAt: new Date("2099-02-01T00:00:00Z"),
          }),
        ),
    });
    return run(
      Effect.gen(function* () {
        yield* seedAccount("u1", ACCOUNT_ID, "old-refresh");
        const tokens = yield* EpicTokens;
        const token = yield* tokens.accessToken("u1");
        expect(Redacted.value(token)).toBe("fresh-access");

        const row = yield* accountRow("u1");
        expect(row?.refreshExpiresAt.toISOString()).toBe(
          "2099-02-01T00:00:00.000Z",
        );
        const plaintext = open(
          testSeedKeyBytes,
          aadOf("u1", ACCOUNT_ID),
          row?.sealed ?? "",
        );
        expect(plaintext).toBeDefined();
        expect(JSON.parse(plaintext ?? "{}")).toEqual({
          refreshToken: "rotated-refresh",
        });
      }),
      client.layer,
    );
  });

  it("cached access token is reused until a minute before expiry", () => {
    let n = 0;
    const client = makeFakeEpicClient({
      refresh: () =>
        Effect.gen(function* () {
          n += 1;
          const nowMs = yield* Clock.currentTimeMillis;
          return tokenSet({
            accessToken: Redacted.make(`access-${n}`),
            accessExpiresAt: new Date(nowMs + 5 * 60 * 1000),
            refreshToken: Redacted.make(`refresh-${n}`),
          });
        }),
    });
    return run(
      Effect.gen(function* () {
        yield* seedAccount("u1", ACCOUNT_ID, "r0");
        const tokens = yield* EpicTokens;

        const first = yield* tokens.accessToken("u1");
        expect(Redacted.value(first)).toBe("access-1");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);

        // Доступ до истечения минутного запаса — кэш, без нового `refresh`.
        yield* TestClock.adjust("3 minutes");
        yield* TestClock.adjust("59 seconds");
        const second = yield* tokens.accessToken("u1");
        expect(Redacted.value(second)).toBe("access-1");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);

        // Ещё секунда — ровно минута до истечения (5 минут от выдачи), кэш уже не годится.
        yield* TestClock.adjust("1 second");
        const third = yield* tokens.accessToken("u1");
        expect(Redacted.value(third)).toBe("access-2");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(2);
      }),
      client.layer,
    );
  });

  it("two concurrent accessToken calls refresh once", () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const started = Effect.runSync(Deferred.make<void>());
    const client = makeFakeEpicClient({
      refresh: () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(gate);
          return tokenSet({
            accessToken: Redacted.make("only-access"),
            accessExpiresAt: new Date("2099-01-01T00:10:00Z"),
          });
        }),
    });
    return run(
      Effect.gen(function* () {
        yield* seedAccount("u1", ACCOUNT_ID, "r0");
        const tokens = yield* EpicTokens;

        const first = yield* Effect.forkChild(tokens.accessToken("u1"));
        // Первый уже держит замок пользователя и ждёт внутри `refresh` —
        // второй вызов точно наткнётся на замок, а не выиграет гонку.
        yield* Deferred.await(started);
        const second = yield* Effect.forkChild(tokens.accessToken("u1"));
        yield* Deferred.succeed(gate, undefined);

        const firstToken = yield* Fiber.join(first);
        const secondToken = yield* Fiber.join(second);
        expect(Redacted.value(firstToken)).toBe("only-access");
        expect(Redacted.value(secondToken)).toBe("only-access");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);
      }),
      client.layer,
    );
  });

  it("invalidGrant marks relink; later exchangeCode fails relink without HTTP", () => {
    const client = makeFakeEpicClient({
      refresh: () =>
        Effect.fail(
          new EpicError({
            kind: "invalidGrant",
            status: 400,
            errorCode: "errors.com.epicgames.account.invalid_grant",
          }),
        ),
    });
    return run(
      Effect.gen(function* () {
        yield* seedAccount("u1", ACCOUNT_ID, "r0");
        const tokens = yield* EpicTokens;

        const error = yield* Effect.flip(tokens.accessToken("u1"));
        expect(error).toBeInstanceOf(EpicTokenError);
        expect(error.kind).toBe("relink");

        const row = yield* accountRow("u1");
        expect(row?.state).toBe("relink");

        // Перепривязки не было — следующий вызов видит `state='relink'` и не
        // стучится к Epic вовсе (ни `refresh`, ни `exchangeCode`).
        const exchangeError = yield* Effect.flip(tokens.exchangeCode("u1"));
        expect(exchangeError.kind).toBe("relink");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);
        expect(
          client.calls.filter((call) => call.name === "exchangeCode"),
        ).toHaveLength(0);
      }),
      client.layer,
    );
  });

  it("link refuses an accountId of another user (taken)", () => {
    const client = makeFakeEpicClient();
    return run(
      Effect.gen(function* () {
        const tokens = yield* EpicTokens;
        expect(
          yield* tokens.link("u1", tokenSet({ accountId: ACCOUNT_ID })),
        ).toBe("linked");
        expect(
          yield* tokens.link("u2", tokenSet({ accountId: ACCOUNT_ID })),
        ).toBe("taken");

        const row = yield* accountRow("u1");
        expect(row?.accountId).toBe(ACCOUNT_ID);
        expect(row?.state).toBe("ok");
        const other = yield* accountRow("u2");
        expect(other).toBeUndefined();
      }),
      client.layer,
    );
  });

  it("revoke kills the session; invalidGrant counts as done", () => {
    const killed: Array<string> = [];
    const okClient = makeFakeEpicClient({
      refresh: () =>
        Effect.succeed(
          tokenSet({ accessToken: Redacted.make("session-access") }),
        ),
      killSession: (accessToken) => {
        killed.push(Redacted.value(accessToken));
        return Effect.void;
      },
    });
    const deadClient = makeFakeEpicClient({
      refresh: () =>
        Effect.fail(
          new EpicError({
            kind: "invalidGrant",
            status: 400,
            errorCode: "errors.com.epicgames.account.invalid_grant",
          }),
        ),
    });

    const row = {
      id: "rev-1",
      userId: "u1",
      accountId: ACCOUNT_ID,
      sealed: sealRefreshToken("u1", ACCOUNT_ID, "soon-to-be-revoked"),
    };

    return run(
      Effect.gen(function* () {
        const tokens = yield* EpicTokens;
        yield* tokens.revoke(row);
        expect(killed).toEqual(["session-access"]);
      }),
      okClient.layer,
    ).then(() =>
      run(
        Effect.gen(function* () {
          const tokens = yield* EpicTokens;
          // Токен уже мёртв у Epic (`invalid_grant`) — отзыв всё равно успешен.
          yield* tokens.revoke(row);
          expect(
            deadClient.calls.filter((call) => call.name === "killSession"),
          ).toHaveLength(0);
        }),
        deadClient.layer,
      ),
    );
  });

  it("sealed value is bound to user and account", () => {
    const client = makeFakeEpicClient();
    return run(
      Effect.gen(function* () {
        const tokens = yield* EpicTokens;
        yield* tokens.link(
          "u1",
          tokenSet({
            accountId: ACCOUNT_ID,
            refreshToken: Redacted.make("r1"),
          }),
        );
        const row = yield* accountRow("u1");
        const sealed = row?.sealed ?? "";

        expect(
          open(testSeedKeyBytes, aadOf("u1", ACCOUNT_ID), sealed),
        ).toBeDefined();
        expect(
          open(testSeedKeyBytes, aadOf("u2", ACCOUNT_ID), sealed),
        ).toBeUndefined();
        expect(
          open(testSeedKeyBytes, aadOf("u1", "some-other-account"), sealed),
        ).toBeUndefined();
      }),
      client.layer,
    );
  });

  it("link A, accessToken, link B, accessToken again: the second call refreshes and uses B", () => {
    const ACCOUNT_B = "epic-acc-2";
    const client = makeFakeEpicClient({
      refresh: (refreshToken) =>
        Effect.succeed(
          Redacted.value(refreshToken) === "refresh-A"
            ? tokenSet({
                accountId: ACCOUNT_ID,
                accessToken: Redacted.make("access-A"),
                refreshToken: Redacted.make("rotated-A"),
              })
            : tokenSet({
                accountId: ACCOUNT_B,
                accessToken: Redacted.make("access-B"),
                refreshToken: Redacted.make("rotated-B"),
              }),
        ),
    });
    return run(
      Effect.gen(function* () {
        const tokens = yield* EpicTokens;

        expect(
          yield* tokens.link(
            "u1",
            tokenSet({
              accountId: ACCOUNT_ID,
              refreshToken: Redacted.make("refresh-A"),
            }),
          ),
        ).toBe("linked");
        const first = yield* tokens.accessToken("u1");
        expect(Redacted.value(first)).toBe("access-A");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);

        // Перепривязка к другому аккаунту Epic — второй `accessToken` не должен
        // отдать токен, кэшированный для A: он обновляется заново и для B.
        expect(
          yield* tokens.link(
            "u1",
            tokenSet({
              accountId: ACCOUNT_B,
              refreshToken: Redacted.make("refresh-B"),
            }),
          ),
        ).toBe("linked");
        const second = yield* tokens.accessToken("u1");
        expect(Redacted.value(second)).toBe("access-B");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(2);

        const row = yield* accountRow("u1");
        expect(row?.accountId).toBe(ACCOUNT_B);
      }),
      client.layer,
    );
  });

  it("account row deleted after caching → accessToken/exchangeCode fail notLinked without HTTP", () => {
    const client = makeFakeEpicClient({
      refresh: () =>
        Effect.succeed(
          tokenSet({ accessToken: Redacted.make("cached-access") }),
        ),
    });
    return run(
      Effect.gen(function* () {
        yield* seedAccount("u1", ACCOUNT_ID, "r0");
        const tokens = yield* EpicTokens;

        const first = yield* tokens.accessToken("u1");
        expect(Redacted.value(first)).toBe("cached-access");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);

        // Отвязка (в процессе API) удаляет строку — кэш больше не должен обслуживать запросы.
        const db = yield* Db;
        yield* db.delete(epicAccounts).where(eq(epicAccounts.userId, "u1"));

        const accessError = yield* Effect.flip(tokens.accessToken("u1"));
        expect(accessError.kind).toBe("notLinked");
        const exchangeError = yield* Effect.flip(tokens.exchangeCode("u1"));
        expect(exchangeError.kind).toBe("notLinked");

        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);
        expect(
          client.calls.filter((call) => call.name === "exchangeCode"),
        ).toHaveLength(0);
      }),
      client.layer,
    );
  });

  it("account marked relink after caching → accessToken fails relink without HTTP", () => {
    const client = makeFakeEpicClient({
      refresh: () =>
        Effect.succeed(
          tokenSet({ accessToken: Redacted.make("cached-access") }),
        ),
    });
    return run(
      Effect.gen(function* () {
        yield* seedAccount("u1", ACCOUNT_ID, "r0");
        const tokens = yield* EpicTokens;

        const first = yield* tokens.accessToken("u1");
        expect(Redacted.value(first)).toBe("cached-access");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);

        // Например, фоновый отзыв/перепривязка извне помечает строку `relink`
        // пока токен ещё в кэше — следующий вызов должен увидеть это, не кэш.
        const db = yield* Db;
        yield* db
          .update(epicAccounts)
          .set({ state: "relink" })
          .where(eq(epicAccounts.userId, "u1"));

        const error = yield* Effect.flip(tokens.accessToken("u1"));
        expect(error.kind).toBe("relink");
        expect(
          client.calls.filter((call) => call.name === "refresh"),
        ).toHaveLength(1);
      }),
      client.layer,
    );
  });

  it("network/5xx/429 from refresh fail unavailable (account stays ok)", async () => {
    for (const kind of ["network", "http", "rateLimited"] as const) {
      const client = makeFakeEpicClient({
        refresh: () =>
          Effect.fail(
            new EpicError({
              kind,
              status: kind === "rateLimited" ? 429 : 500,
              errorCode: null,
            }),
          ),
      });
      await run(
        Effect.gen(function* () {
          yield* seedAccount("u1", ACCOUNT_ID, "r0");
          const tokens = yield* EpicTokens;

          const error = yield* Effect.flip(tokens.accessToken("u1"));
          expect(error).toBeInstanceOf(EpicTokenError);
          expect(error.kind).toBe("unavailable");

          const row = yield* accountRow("u1");
          expect(row?.state).toBe("ok");
        }),
        client.layer,
      );
    }
  });
});
