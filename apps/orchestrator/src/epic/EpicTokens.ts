// Переработка refresh-токена Epic в короткоживущий access-токен и код обмена (план «Epic Games
// Store», задача 8): access-токен — кэш в памяти (на пользователя, до перезапуска, истина — в БД),
// refresh-токен — только запечатанным (`epic_accounts.sealed`, формат и AAD как у
// `SteamLoginSeeds.ts`/`Sealed.ts`). Обновления одного пользователя идут по очереди — `Semaphore(1)`
// в `Map`, иначе два параллельных запроса одной сессии дважды покрутят refresh-токен (Epic отдаёт
// новый при каждом обновлении, прежний сразу перестаёт работать) и один из них тут же получит
// `invalid_grant`, хотя на самом деле аккаунт в порядке.
// Никогда не логировать содержимое токенов/кодов — только `userId` (как в `SteamLoginSeeds.ts`).
import type { Db } from "@cg/db";
import { Clock, Context, Data, Duration, Effect, Fiber, Layer, Redacted, Semaphore } from "effect";
import { EpicClient, EpicError, type EpicTokenSet } from "./EpicClient";
import * as EpicRepo from "./EpicRepo";
import { open, seal } from "../Sealed";

/**
 * Токен недоступен прямо сейчас: `notLinked` — аккаунт не привязан;
 * `relink` — refresh-токен протух/отозван Epic (`invalid_grant`), нужна
 * новая привязка (аккаунт уже помечен `state='relink'`); `unavailable` —
 * сеть/5xx/429 у Epic, попробовать ещё раз позже (аккаунт остаётся
 * `state='ok'`).
 */
export class EpicTokenError extends Data.TaggedError("EpicTokenError")<{
  readonly kind: "notLinked" | "relink" | "unavailable";
}> {}

/**
 * Общий срок кода обмена перед `StartSession`/`InstallGame` (финальное ревью,
 * F4): обновление токена и сам обмен — два запроса к Epic по 45 с
 * (`EpicClient`), и проход планировщика/диспетчера стоял бы до ~90 с, задерживая
 * запуски Steam. Вход и синхронизация этим сроком не ограничены.
 */
export const LAUNCH_EXCHANGE_TIMEOUT = Duration.seconds(10);

/**
 * `exchangeCode` с общим сроком `LAUNCH_EXCHANGE_TIMEOUT`: не уложился —
 * `EpicTokenError({ kind: "unavailable" })`, как временная недоступность Epic
 * (сессия или задача проваливаются без повтора). Обмен идёт в отдельном
 * fiber'е, а по истечении срока его прерывание не ждём: обновление refresh-токена
 * внутри — неразрывное (`refreshIfNeeded`), и ждать его — те же 45 с; оно
 * допишет повёрнутый токен в БД само, а код обмена просто пропадёт.
 */
export const exchangeCodeWithin = (
  epic: EpicTokensShape,
  userId: string,
): Effect.Effect<Redacted.Redacted<string>, EpicTokenError, Db> =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkDetach(epic.exchangeCode(userId));
    const abandon = Effect.forkDetach(Fiber.interrupt(fiber));
    return yield* Fiber.join(fiber).pipe(
      Effect.onInterrupt(() => abandon),
      Effect.timeoutOrElse({
        duration: LAUNCH_EXCHANGE_TIMEOUT,
        orElse: () =>
          Effect.logWarning("Epic exchange code timed out", { userId }).pipe(
            Effect.andThen(abandon),
            Effect.andThen(Effect.fail(new EpicTokenError({ kind: "unavailable" }))),
          ),
      }),
    );
  });

/** Секретная часть аккаунта, которая шифруется (как `Secret` в `SteamLoginSeeds.ts`). */
interface Secret {
  readonly refreshToken: string;
}

/** Привязка шифротекста к строке — ровно как `SteamLoginSeeds.aadOf`, но для аккаунта Epic. */
const aadOf = (userId: string, accountId: string) => JSON.stringify([userId, accountId]);

/** Разобрать расшифрованный текст в `Secret`; неожиданная форма — `null` (как порча). */
const parseSecret = (plaintext: string): Secret | null => {
  try {
    const value: unknown = JSON.parse(plaintext);
    if (
      typeof value === "object" &&
      value !== null &&
      "refreshToken" in value &&
      typeof value.refreshToken === "string"
    )
      return { refreshToken: value.refreshToken };
    return null;
  } catch {
    return null;
  }
};

/** Запас перед истечением access-токена, после которого кэш не используется. */
const EXPIRY_MARGIN = Duration.seconds(60);

export interface EpicTokensShape {
  /**
   * Access-токен: каждый вызов сначала читает строку `epic_accounts`
   * (`accountOf`, истина — в БД). Кэш в памяти используется только если
   * строка есть, `state === 'ok'` и её `accountId` совпадает с тем, на
   * который был выдан кэшированный токен — иначе кэш для пользователя
   * отбрасывается и берётся свежий `refresh`. Нет строки — `notLinked`;
   * `state === 'relink'` — `relink`, без обращения к Epic.
   */
  readonly accessToken: (userId: string) => Effect.Effect<Redacted.Redacted<string>, EpicTokenError, Db>;
  /** Короткоживущий код обмена (для запуска/установки сессией игрока, задача 10). */
  readonly exchangeCode: (userId: string) => Effect.Effect<Redacted.Redacted<string>, EpicTokenError, Db>;
  /** Привязать аккаунт Epic (после входа по коду устройства, задача 9). */
  readonly link: (
    userId: string,
    tokens: EpicTokenSet,
  ) => Effect.Effect<"linked" | "taken", never, Db>;
  /** Отозвать refresh-токен из очереди отзывов (`EpicRepo.revocations`, задача 9). */
  readonly revoke: (row: EpicRepo.EpicRevocationRow) => Effect.Effect<void, EpicError>;
}

const make = (seedKey: Uint8Array) =>
  Effect.gen(function* () {
    const client = yield* EpicClient;

    /**
     * Access-токен в памяти — кэш, не истина (истина — `sealed` в БД).
     * `accountId` хранится рядом с токеном, чтобы отличить его от токена,
     * выданного для другого (прежнего) привязанного аккаунта того же
     * пользователя — иначе перепривязка к другому аккаунту Epic будет молча
     * обслуживаться токеном старого.
     */
    const cache = new Map<
      string,
      {
        readonly accountId: string;
        readonly accessToken: Redacted.Redacted<string>;
        readonly accessExpiresAt: Date;
      }
    >();
    /** По одному обновлению refresh-токена на пользователя одновременно. */
    const locks = new Map<string, Semaphore.Semaphore>();
    const lockOf = (userId: string): Semaphore.Semaphore => {
      const existing = locks.get(userId);
      if (existing !== undefined) return existing;
      const created = Semaphore.makeUnsafe(1);
      locks.set(userId, created);
      return created;
    };

    const sealRefreshToken = (
      userId: string,
      accountId: string,
      refreshToken: Redacted.Redacted<string>,
    ) =>
      seal(
        seedKey,
        aadOf(userId, accountId),
        JSON.stringify({ refreshToken: Redacted.value(refreshToken) } satisfies Secret),
      );

    /** `invalidGrant` у Epic → токен мёртв, просит перепривязку; иначе — временно недоступно. */
    const toTokenError = (
      userId: string,
      error: EpicError,
    ): Effect.Effect<never, EpicTokenError, Db> =>
      error.kind === "invalidGrant"
        ? EpicRepo.markRelink(userId).pipe(
            Effect.andThen(Effect.fail(new EpicTokenError({ kind: "relink" }))),
          )
        : Effect.fail(new EpicTokenError({ kind: "unavailable" }));

    /** Расшифрованный refresh-токен строки; порча `sealed` — тоже причина перепривязки. */
    const refreshTokenOf = (
      row: EpicRepo.EpicAccountRow,
    ): Effect.Effect<Redacted.Redacted<string>, EpicTokenError, Db> =>
      Effect.gen(function* () {
        const plaintext = open(seedKey, aadOf(row.userId, row.accountId), row.sealed);
        const secret = plaintext === undefined ? null : parseSecret(plaintext);
        if (secret === null) {
          yield* Effect.logWarning(
            "Epic account sealed value cannot be decrypted, needs relink",
            { userId: row.userId },
          );
          yield* EpicRepo.markRelink(row.userId);
          return yield* Effect.fail(new EpicTokenError({ kind: "relink" }));
        }
        return Redacted.make(secret.refreshToken);
      });

    /**
     * Взять access-токен из кэша или обновить; вызывается только под замком
     * пользователя. Истина — всегда строка `epic_accounts` (`accountOf`):
     * нет строки — `notLinked`; `state === 'relink'` — `relink` без
     * обращения к Epic; кэш используется только когда он выдан для того же
     * `accountId`, что в строке — токен другого (прежнего) аккаунта
     * отбрасывается, и берётся свежий `refresh`.
     */
    const refreshIfNeeded = (
      userId: string,
    ): Effect.Effect<Redacted.Redacted<string>, EpicTokenError, Db> =>
      Effect.gen(function* () {
        const row = yield* EpicRepo.accountOf(userId);
        if (row === undefined) {
          cache.delete(userId);
          return yield* Effect.fail(new EpicTokenError({ kind: "notLinked" }));
        }
        if (row.state === "relink") {
          cache.delete(userId);
          return yield* Effect.fail(new EpicTokenError({ kind: "relink" }));
        }

        const cached = cache.get(userId);
        if (cached !== undefined && cached.accountId !== row.accountId) cache.delete(userId);

        const nowMs = yield* Clock.currentTimeMillis;
        const fresh = cache.get(userId);
        if (
          fresh !== undefined &&
          fresh.accessExpiresAt.getTime() - Duration.toMillis(EXPIRY_MARGIN) > nowMs
        )
          return fresh.accessToken;

        const refreshToken = yield* refreshTokenOf(row);
        // Вызов Epic и запись повёрнутого refresh-токена в БД — одной
        // неразрывной операцией: прерывание фибера между успешным ответом
        // Epic и записью `saveSealed` потеряло бы единственную копию нового
        // refresh-токена (прежний у Epic уже не работает).
        const tokens = yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const tokens = yield* client
              .refresh(refreshToken)
              .pipe(Effect.catchTag("EpicError", (error) => toTokenError(userId, error)));
            const sealed = sealRefreshToken(userId, row.accountId, tokens.refreshToken);
            yield* EpicRepo.saveSealed(userId, row.accountId, sealed, tokens.refreshExpiresAt);
            return tokens;
          }),
        );
        cache.set(userId, {
          accountId: row.accountId,
          accessToken: tokens.accessToken,
          accessExpiresAt: tokens.accessExpiresAt,
        });
        return tokens.accessToken;
      });

    /** Под замком пользователя: второй параллельный вызов видит уже обновлённый кэш. */
    const ensure = (userId: string) => lockOf(userId).withPermit(refreshIfNeeded(userId));

    const accessToken: EpicTokensShape["accessToken"] = (userId) => ensure(userId);

    const exchangeCode: EpicTokensShape["exchangeCode"] = (userId) =>
      ensure(userId).pipe(
        Effect.flatMap((token) =>
          client.exchangeCode(token).pipe(
            Effect.catchTag("EpicError", (error) => {
              // Код обмена не выдался и по причине, не связанной с протухшим
              // refresh-токеном (сеть/5xx и т.п.) — не стоит доверять
              // кэшированному access-токену дальше, следующий вызов должен
              // перепроверить `epic_accounts` и, если нужно, обновиться заново.
              cache.delete(userId);
              return toTokenError(userId, error);
            }),
          ),
        ),
      );

    /** Привязка меняет аккаунт, на который выдан кэш, — под тем же замком, что и `refreshIfNeeded`. */
    const link: EpicTokensShape["link"] = (userId, tokens) =>
      lockOf(userId).withPermit(
        Effect.gen(function* () {
          const now = new Date(yield* Clock.currentTimeMillis);
          const sealed = sealRefreshToken(userId, tokens.accountId, tokens.refreshToken);
          const result = yield* EpicRepo.linkAccount(
            userId,
            {
              accountId: tokens.accountId,
              displayName: tokens.displayName,
              sealed,
              refreshExpiresAt: tokens.refreshExpiresAt,
            },
            now,
          );
          cache.delete(userId);
          return result;
        }),
      );

    const revoke: EpicTokensShape["revoke"] = (row) =>
      Effect.gen(function* () {
        const plaintext = open(seedKey, aadOf(row.userId, row.accountId), row.sealed);
        const secret = plaintext === undefined ? null : parseSecret(plaintext);
        if (secret === null) {
          yield* Effect.logWarning(
            "Epic revocation sealed value cannot be decrypted, dropped",
            { userId: row.userId },
          );
          return;
        }
        const refreshToken = Redacted.make(secret.refreshToken);
        const tokens = yield* client.refresh(refreshToken).pipe(
          Effect.catchTag("EpicError", (error) =>
            // Токен уже мёртв у Epic — отзывать нечего, это успех, а не ошибка.
            error.kind === "invalidGrant" ? Effect.succeed(null) : Effect.fail(error),
          ),
        );
        if (tokens === null) return;
        yield* client.killSession(tokens.accessToken);
      });

    return { accessToken, exchangeCode, link, revoke } satisfies EpicTokensShape;
  });

export class EpicTokens extends Context.Service<EpicTokens, EpicTokensShape>()(
  "@cg/orchestrator/EpicTokens",
) {
  /** Боевой слой: `seedKey` — тот же `SEED_KEY` (32 байта), что у `SteamLoginSeeds`. */
  static readonly layer = (
    seedKey: Uint8Array,
  ): Layer.Layer<EpicTokens, never, EpicClient | Db> => Layer.effect(EpicTokens, make(seedKey));

  /**
   * Фейк для тестов других модулей (задачи 9/10) — без HTTP и без БД.
   * `codes[userId]` — строка → `accessToken`/`exchangeCode` отдают её как
   * `Redacted`; `"relink"`/`"unavailable"` → соответствующая `EpicTokenError`;
   * нет ключа → `notLinked`. `link` всегда отвечает `"linked"`, `revoke` —
   * успехом: эти два метода параметром `codes` не управляются.
   */
  static readonly fake = (
    codes: Readonly<Record<string, string | "relink" | "unavailable">>,
  ): Layer.Layer<EpicTokens> => {
    const resolve = (userId: string): Effect.Effect<Redacted.Redacted<string>, EpicTokenError> => {
      const value = codes[userId];
      if (value === undefined) return Effect.fail(new EpicTokenError({ kind: "notLinked" }));
      if (value === "relink") return Effect.fail(new EpicTokenError({ kind: "relink" }));
      if (value === "unavailable") return Effect.fail(new EpicTokenError({ kind: "unavailable" }));
      return Effect.succeed(Redacted.make(value));
    };
    return Layer.succeed(EpicTokens, {
      accessToken: resolve,
      exchangeCode: resolve,
      link: () => Effect.succeed("linked" as const),
      revoke: () => Effect.void,
    });
  };
}
