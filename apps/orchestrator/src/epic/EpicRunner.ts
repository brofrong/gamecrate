// Фоновый цикл Epic Games Store (план «Epic Games Store», задача 9): ведёт попытки привязки
// аккаунта по коду устройства (`epic_logins`) от `pending` до итога, разбирает очередь
// синхронизаций библиотеки (`epic_accounts.syncRequestedAt`, задача 8 — `EpicLibrary.syncLibrary`)
// и очередь отзывов refresh-токена (`epic_revocations`, задача 2). Магазин выключен
// (`loadEgsSettings().enabled === false`) — ни одного запроса к Epic: `pending`-попытки падают
// `epicDisabledReason`, синхронизации и отзывы просто ждут следующего включения.
//
// Устройство попытки входа — как `SteamLoginRunner`: раннер подхватывает `pending`-строки раз в
// `EPIC_RUNNER_INTERVAL`, на каждую — свой fiber в scope слоя, который сам ведёт её до конца
// (код устройства → ожидание подтверждения опросом → обмен → привязка → закрытие Switch-сессии).
// `device_code` живёт только в памяти этого fiber'а, поэтому при перезапуске оркестратора все
// `waiting`-попытки предыдущего процесса безнадёжны — `failWaitingOnStart` проваливает их сразу
// (Review Focus 1, «Оркестратор перезапустился посреди входа по коду»).
import { Db, loadEgsSettings } from "@cg/db";
import {
  epicAccountTakenReason,
  epicDisabledReason,
  epicExchangeFailedReason,
  epicLoginRetryReason,
} from "@cg/rpc";
import { Cause, Data, DateTime, Duration, Effect, Layer, Redacted, Result, Schedule, Scope } from "effect";
import { EpicClient } from "./EpicClient";
import { syncLibrary } from "./EpicLibrary";
import * as EpicRepo from "./EpicRepo";
import { EpicTokens } from "./EpicTokens";
import { logFailure } from "../SessionRunner";

/** Период подхвата новых попыток привязки, очереди синхронизаций и очереди отзывов. */
export const EPIC_RUNNER_INTERVAL = "2 seconds";

/** Не больше стольких попыток привязки одновременно на процесс (как `SteamLoginRunner.MAX_ACTIVE`). */
export const MAX_ACTIVE_LOGINS = 20;

/** Не больше стольких синхронизаций/отзывов одновременно за тик. */
export const SYNC_CONCURRENCY = 2;

/** Синхронизация не удалась (сеть/лимиты/перепривязка Epic) — следующая попытка не раньше этого срока. */
export const SYNC_RETRY_AFTER = Duration.minutes(30);

/** Опрос кода устройства — не чаще, чем раз в это время, даже если Epic выдал меньший интервал. */
const MIN_POLL_INTERVAL = Duration.seconds(5);

/** На сколько растёт интервал опроса при ответе Epic `slow_down`. */
const SLOW_DOWN_STEP = Duration.seconds(5);

/**
 * Итог попытки уже записан в БД (отмена/истечение/обмен/крах) — сигнал
 * прекратить конвейер попытки без дальнейших действий. Никогда не выходит из
 * `runLoginAttempt` — перехватывается там же, сразу после входа в `Effect.gen`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- без полей, вызывается `new AttemptStopped()`
class AttemptStopped extends Data.TaggedError("AttemptStopped")<{}> {}

export interface EpicRunnerOptions {
  /** Период подхвата/синхронизаций/отзывов (по умолчанию `EPIC_RUNNER_INTERVAL`; тесты — короче). */
  readonly interval?: Duration.Input;
}

const make = (options: EpicRunnerOptions) =>
  Effect.gen(function* () {
    const interval = options.interval ?? EPIC_RUNNER_INTERVAL;
    const client = yield* EpicClient;
    const epicTokens = yield* EpicTokens;
    const scope = yield* Scope.Scope;
    /** Попытки привязки, которые ведёт этот процесс. */
    const active = new Set<string>();

    const staleWaiting = yield* EpicRepo.failWaitingOnStart(epicLoginRetryReason);
    if (staleWaiting.length > 0)
      yield* Effect.logWarning("Interrupted Epic logins failed on start", {
        attempts: staleWaiting,
      });

    /**
     * Опрос кода устройства раз в `pollInterval`, пока Epic не ответит итогом
     * или код не истечёт. Перед каждым опросом — проверка строки попытки:
     * строки нет или она `cancelled` — стоп без запроса к Epic; `expiresAt`
     * истёк — `expired`. `pending` (игрок ещё не подтвердил) — опрос снова тем
     * же интервалом; `slow_down` — тот же опрос, но интервал растёт на
     * `SLOW_DOWN_STEP` (Review Focus 5). Прочие ошибки Epic (сеть/5xx/429/
     * просрочен сам код устройства иначе, чем через `not_found`) — `failed`.
     */
    const pollFor = (
      attempt: EpicRepo.PendingEpicLogin,
      deviceCode: Redacted.Redacted<string>,
      pollInterval: Duration.Duration,
    ): Effect.Effect<Redacted.Redacted<string>, AttemptStopped, Db> =>
      Effect.gen(function* () {
        yield* Effect.sleep(pollInterval);
        const row = yield* EpicRepo.loginState(attempt.id);
        if (row === undefined || row.state === "cancelled")
          return yield* Effect.fail(new AttemptStopped());
        const now = yield* DateTime.nowAsDate;
        if (row.expiresAt !== null && now.getTime() >= row.expiresAt.getTime()) {
          yield* EpicRepo.finishLogin(attempt.id, "expired", null);
          return yield* Effect.fail(new AttemptStopped());
        }
        const polled = yield* client.pollDeviceCode(deviceCode).pipe(Effect.result);
        if (Result.isSuccess(polled)) return polled.success;
        switch (polled.failure.kind) {
          case "pending":
            return yield* pollFor(attempt, deviceCode, pollInterval);
          case "slowDown":
            return yield* pollFor(attempt, deviceCode, Duration.sum(pollInterval, SLOW_DOWN_STEP));
          case "expired":
            yield* EpicRepo.finishLogin(attempt.id, "expired", null);
            return yield* Effect.fail(new AttemptStopped());
          default:
            yield* EpicRepo.finishLogin(attempt.id, "failed", epicLoginRetryReason);
            return yield* Effect.fail(new AttemptStopped());
        }
      });

    /**
     * Одна попытка привязки от `pending` до итога: код устройства →
     * `waiting` → опрос (`pollFor`) → обмен кода → токены лаунчера →
     * `EpicTokens.link` → закрытие Switch-сессии. `setWaitingLogin` вернул
     * `false` — попытку отменили, пока мы ждали код устройства у Epic,
     * ничего больше не делаем (строка уже в её финальном для отмены виде).
     */
    const runLoginAttempt = (attempt: EpicRepo.PendingEpicLogin) =>
      Effect.gen(function* () {
        const switchToken = yield* client.switchClientToken();
        const deviceAuth = yield* client.deviceAuthorization(switchToken);
        const now = yield* DateTime.nowAsDate;
        const accepted = yield* EpicRepo.setWaitingLogin(attempt.id, {
          userCode: deviceAuth.userCode,
          verifyUrl: deviceAuth.verifyUrl,
          expiresAt: new Date(now.getTime() + deviceAuth.expiresIn * 1000),
        });
        if (!accepted) return;

        const switchAccessToken = yield* pollFor(
          attempt,
          deviceAuth.deviceCode,
          Duration.max(Duration.seconds(deviceAuth.interval), MIN_POLL_INTERVAL),
        );

        const exchangeCodeValue = yield* client.exchangeCode(switchAccessToken).pipe(
          Effect.catchTag("EpicError", () =>
            EpicRepo.finishLogin(attempt.id, "failed", epicExchangeFailedReason).pipe(
              Effect.andThen(Effect.fail(new AttemptStopped())),
            ),
          ),
        );
        const tokens = yield* client.launcherTokens(exchangeCodeValue).pipe(
          Effect.catchTag("EpicError", () =>
            EpicRepo.finishLogin(attempt.id, "failed", epicExchangeFailedReason).pipe(
              Effect.andThen(Effect.fail(new AttemptStopped())),
            ),
          ),
        );
        const linkResult = yield* epicTokens.link(attempt.userId, tokens);
        yield* linkResult === "taken"
          ? EpicRepo.finishLogin(attempt.id, "failed", epicAccountTakenReason)
          : EpicRepo.finishLogin(attempt.id, "done", null);
        // Switch-токен сделал своё дело (обмен кода прошёл) — закрываем его
        // сессию у Epic независимо от итога привязки; неудача здесь не меняет
        // итог попытки, только лог.
        yield* client.killSession(switchAccessToken).pipe(
          Effect.catchTag("EpicError", (error) =>
            Effect.logWarning("Epic killSession (Switch) failed", { errorKind: error.kind }),
          ),
        );
      }).pipe(
        Effect.catchTag("AttemptStopped", () => Effect.void),
        Effect.catchTag("EpicError", () =>
          EpicRepo.finishLogin(attempt.id, "failed", epicLoginRetryReason),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError("Epic login attempt crashed", Cause.pretty(cause)).pipe(
                Effect.andThen(EpicRepo.finishLogin(attempt.id, "failed", epicLoginRetryReason)),
              ),
        ),
        logFailure("Closing an Epic login attempt failed"),
        Effect.ensuring(Effect.sync(() => active.delete(attempt.id))),
        Effect.annotateLogs({ attemptId: attempt.id, userId: attempt.userId }),
      );

    /**
     * Магазин выключен — все `pending`-попытки падают `epicDisabledReason`,
     * ни одного запроса к Epic; иначе подхватить новые `pending`-попытки, не
     * больше `MAX_ACTIVE_LOGINS` всего, каждая — свой fiber в scope слоя.
     */
    const processLogins = Effect.gen(function* () {
      const settings = yield* loadEgsSettings;
      if (!settings.enabled) {
        const failed = yield* EpicRepo.failAllPending(epicDisabledReason);
        if (failed.length > 0)
          yield* Effect.logInfo("Epic logins failed: store disabled", { attempts: failed });
        return;
      }
      const fresh = yield* EpicRepo.pendingLogins(MAX_ACTIVE_LOGINS - active.size, [...active]);
      for (const attempt of fresh) {
        active.add(attempt.id);
        yield* Effect.forkIn(runLoginAttempt(attempt), scope);
      }
    }).pipe(logFailure("Picking up Epic logins failed"));

    const retryAt = (now: Date): Date => new Date(now.getTime() + Duration.toMillis(SYNC_RETRY_AFTER));

    /**
     * Одна синхронизация из очереди: `relink` — ничего больше не делаем,
     * аккаунт уже помечен и ждёт новой привязки игроком; любая другая
     * неудача (сеть/5xx/429 у `EpicTokens`/`EpicClient`) откладывает
     * следующую попытку на `SYNC_RETRY_AFTER` (Review Focus 5). Успех
     * отмечает `EpicRepo.markSynced` сама `syncLibrary`.
     */
    const syncOne = (userId: string, now: Date) =>
      syncLibrary(userId, now).pipe(
        Effect.asVoid,
        Effect.catchTag("EpicTokenError", (error) =>
          error.kind === "relink"
            ? Effect.void
            : EpicRepo.markSyncFailed(userId, error.kind, retryAt(now)),
        ),
        Effect.catchTag("EpicError", (error) =>
          EpicRepo.markSyncFailed(userId, error.kind, retryAt(now)),
        ),
      );

    const processSyncQueue = (now: Date) =>
      Effect.gen(function* () {
        const settings = yield* loadEgsSettings;
        if (!settings.enabled) return;
        const queue = yield* EpicRepo.syncQueue(SYNC_CONCURRENCY, now);
        yield* Effect.forEach(queue, (userId) => syncOne(userId, now), {
          concurrency: SYNC_CONCURRENCY,
        });
      }).pipe(logFailure("Processing the Epic sync queue failed"));

    /**
     * Отзывы refresh-токена: `EpicTokens.revoke` (успех = Epic подтвердил или
     * токен уже был мёртв), затем `deleteRevocation`. Сбой (сеть/5xx/429) —
     * строка остаётся в очереди, следующий тик попробует снова.
     */
    const processRevocations = Effect.gen(function* () {
      const settings = yield* loadEgsSettings;
      if (!settings.enabled) return;
      const rows = yield* EpicRepo.revocations(SYNC_CONCURRENCY);
      yield* Effect.forEach(
        rows,
        (row) =>
          epicTokens.revoke(row).pipe(
            Effect.andThen(EpicRepo.deleteRevocation(row.id)),
            Effect.catchTag("EpicError", (error) =>
              Effect.logWarning("Epic revocation failed", { errorKind: error.kind }),
            ),
          ),
        { concurrency: SYNC_CONCURRENCY },
      );
    }).pipe(logFailure("Processing Epic revocations failed"));

    const tick = (now: Date) =>
      Effect.gen(function* () {
        yield* processLogins;
        yield* processSyncQueue(now);
        yield* processRevocations;
      });

    yield* DateTime.nowAsDate.pipe(
      Effect.flatMap(tick),
      Effect.repeat(Schedule.spaced(interval)),
      Effect.forkIn(scope),
    );
  });

export class EpicRunner {
  /** Раннер с параметрами (тесты — короткий `interval`). */
  static readonly layerWith = (
    options: EpicRunnerOptions,
  ): Layer.Layer<never, never, Db | EpicClient | EpicTokens> =>
    Layer.effectDiscard(make(options).pipe(Effect.orDie));

  /**
   * При старте — `failWaitingOnStart`, затем раз в `EPIC_RUNNER_INTERVAL`
   * подхват попыток привязки, очередь синхронизаций и очередь отзывов.
   */
  static readonly layer = EpicRunner.layerWith({});
}
