// Фоновый цикл Epic Games Store (план «Epic Games Store», задача 9): ведёт попытки привязки
// аккаунта по коду устройства (`epic_logins`) от `pending` до итога, разбирает очередь
// синхронизаций библиотеки (`epic_accounts.syncRequestedAt`, задача 8 — `EpicLibrary.syncLibrary`)
// и очередь отзывов refresh-токена (`epic_revocations`, задача 2). Магазин выключен
// (`loadEgsSettings().enabled === false`) — ни одного запроса к Epic: `pending` и `waiting`
// попытки падают `epicDisabledReason` (fiber'ы `waiting`-попыток сначала прерываются — Fix
// round 1, иначе они бы продолжали опрос/обмен в фоне, пока магазин выключен), синхронизации
// и отзывы просто ждут следующего включения, неудачный отзыв — ещё и отступает на
// `SYNC_RETRY_AFTER` (`EpicRepo.markRevocationRetry`), чтобы не долбить Epic каждый тик.
//
// Устройство попытки входа — как `SteamLoginRunner`: раннер подхватывает `pending`-строки раз в
// `EPIC_RUNNER_INTERVAL`, на каждую — свой fiber в scope слоя, который сам ведёт её до конца
// (код устройства → ожидание подтверждения опросом → обмен → привязка → закрытие Switch-сессии).
// `device_code` живёт только в памяти этого fiber'а, поэтому при перезапуске оркестратора все
// `waiting`-попытки предыдущего процесса безнадёжны — `failWaitingOnStart` проваливает их сразу
// (Review Focus 1, «Оркестратор перезапустился посреди входа по коду»). Fiber каждой попытки
// отслеживается в `active` (не только для подсчёта `MAX_ACTIVE_LOGINS`, но и чтобы выключатель
// мог их прервать), поэтому при выключении магазина это не только запись в БД, но и настоящая
// остановка фонового опроса/обмена.
import { Db, loadEgsSettings } from "@cg/db";
import {
  epicAccountTakenReason,
  epicDisabledReason,
  epicExchangeFailedReason,
  epicLoginRetryReason,
} from "@cg/rpc";
import type { EgsSettings } from "@cg/rpc";
import { Cause, Data, DateTime, Duration, Effect, Fiber, Layer, Redacted, Result, Schedule, Scope } from "effect";
import { EpicClient, type EpicError } from "./EpicClient";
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

/** Шаг привязки, на котором Epic ответил ошибкой (поле `step` предупреждения «Epic link failed»). */
type LinkStep =
  | "switchClientToken"
  | "deviceAuthorization"
  | "pollDeviceCode"
  | "exchangeCode"
  | "launcherTokens";

/**
 * Предупреждение о неудачном шаге привязки (в центральные логи): шаг, тег и вид ошибки, HTTP-статус
 * и `errorCode`/`errorMessage` Epic. Ни токенов, ни кодов (устройства, обмена, игрока), ни тел
 * запросов/ответов: `EpicError` их не несёт, а `errorMessage` уже очищен клиентом
 * (`EpicClient.safeErrorMessage`). `attemptId`/`userId` добавляет `annotateLogs` попытки.
 */
const logLinkFailure = (step: LinkStep) => (error: EpicError) =>
  Effect.logWarning("Epic link failed", {
    step,
    errorTag: error._tag,
    errorKind: error.kind,
    status: error.status,
    errorCode: error.errorCode,
    errorMessage: error.errorMessage ?? null,
  });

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
    /**
     * Попытки привязки, которые ведёт этот процесс — id попытки → её fiber.
     * Храним сам fiber (не только id, как раньше), чтобы выключатель
     * (`processLogins`, магазин выключен) мог реально прервать опрос/обмен
     * в фоне, а не только пометить строку в БД (Fix round 1, п. 1).
     */
    const active = new Map<string, Fiber.Fiber<void, never>>();

    const staleWaiting = yield* EpicRepo.failWaitingOnStart(epicLoginRetryReason);
    if (staleWaiting.length > 0)
      yield* Effect.logWarning("Interrupted Epic logins failed on start", {
        attempts: staleWaiting,
      });

    /**
     * Опрос кода устройства раз в `pollInterval`, пока Epic не ответит итогом
     * или код не истечёт. Перед каждым опросом — проверка строки попытки:
     * строки нет или её состояние — любое, кроме `waiting` (отмена, выключение
     * магазина — второй рубеж выключателя вдобавок к прерыванию fiber'а самим
     * `processLogins`, Fix round 1, п. 1 — и т.п.) — стоп без запроса к Epic;
     * `expiresAt` истёк — `expired`. `pending` (игрок ещё не подтвердил) —
     * опрос снова тем же интервалом; `slow_down` и `rateLimited` (429 во время
     * самого опроса — не сбой, Epic просит подождать) — тот же опрос, но
     * интервал растёт на `SLOW_DOWN_STEP` (Review Focus 5), ограничено сроком
     * кода устройства (проверка `expiresAt` выше на каждой итерации). Прочие
     * ошибки Epic (сеть/5xx/просрочен сам код устройства иначе, чем через
     * `not_found`) — `failed`.
     */
    const pollFor = (
      attempt: EpicRepo.PendingEpicLogin,
      deviceCode: Redacted.Redacted<string>,
      pollInterval: Duration.Duration,
    ): Effect.Effect<Redacted.Redacted<string>, AttemptStopped, Db> =>
      Effect.gen(function* () {
        yield* Effect.sleep(pollInterval);
        const row = yield* EpicRepo.loginState(attempt.id);
        if (row === undefined || row.state !== "waiting")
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
          case "rateLimited":
            return yield* pollFor(attempt, deviceCode, Duration.sum(pollInterval, SLOW_DOWN_STEP));
          case "expired":
            yield* EpicRepo.finishLogin(attempt.id, "expired", null);
            return yield* Effect.fail(new AttemptStopped());
          default:
            yield* logLinkFailure("pollDeviceCode")(polled.failure);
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
        const switchToken = yield* client
          .switchClientToken()
          .pipe(Effect.tapError(logLinkFailure("switchClientToken")));
        const deviceAuth = yield* client
          .deviceAuthorization(switchToken)
          .pipe(Effect.tapError(logLinkFailure("deviceAuthorization")));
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

        // Третий рубеж выключателя (первый — прерывание fiber'а самим
        // `processLogins`, второй — проверка состояния строки в `pollFor`):
        // между успешным опросом и обменом кода магазин мог выключиться —
        // перепроверяем прямо перед первым оставшимся запросом к Epic
        // (`exchangeCode`). Выключен — вообще никакого запроса, даже
        // `killSession`: Switch-токен просто протухнет сам (Fix round 1, п. 1).
        const settingsNow = yield* loadEgsSettings;
        if (!settingsNow.enabled) return yield* Effect.fail(new AttemptStopped());

        // Switch-токен закрывается при любом исходе отсюда (успех, неудача
        // обмена/токенов лаунчера или отмена привязки прямо перед `link`,
        // Fix round 1, п. 4b/4c) — кроме самого выключателя выше: тот не
        // делает вообще ни одного запроса к Epic.
        const killSwitchSession = client.killSession(switchAccessToken).pipe(
          Effect.catchTag("EpicError", (error) =>
            Effect.logWarning("Epic killSession (Switch) failed", { errorKind: error.kind }),
          ),
        );

        const exchangeCodeValue = yield* client.exchangeCode(switchAccessToken).pipe(
          Effect.catchTag("EpicError", (error) =>
            logLinkFailure("exchangeCode")(error).pipe(
              Effect.andThen(EpicRepo.finishLogin(attempt.id, "failed", epicExchangeFailedReason)),
              Effect.andThen(killSwitchSession),
              Effect.andThen(Effect.fail(new AttemptStopped())),
            ),
          ),
        );
        const tokens = yield* client.launcherTokens(exchangeCodeValue).pipe(
          Effect.catchTag("EpicError", (error) =>
            logLinkFailure("launcherTokens")(error).pipe(
              Effect.andThen(EpicRepo.finishLogin(attempt.id, "failed", epicExchangeFailedReason)),
              Effect.andThen(killSwitchSession),
              Effect.andThen(Effect.fail(new AttemptStopped())),
            ),
          ),
        );

        // Между опросом и этим местом строку могли отменить (RPC игрока) или
        // выключатель (следующим тиком) — перечитываем перед привязкой: не
        // `waiting` — привязки не делаем, только закрываем Switch-сессию и
        // останавливаемся (Fix round 1, п. 4c).
        const current = yield* EpicRepo.loginState(attempt.id);
        if (current === undefined || current.state !== "waiting") {
          yield* killSwitchSession;
          return yield* Effect.fail(new AttemptStopped());
        }

        const linkResult = yield* epicTokens.link(attempt.userId, tokens);
        yield* linkResult === "taken"
          ? EpicRepo.finishLogin(attempt.id, "failed", epicAccountTakenReason)
          : EpicRepo.finishLogin(attempt.id, "done", null);
        // Switch-токен сделал своё дело (обмен кода прошёл) — закрываем его
        // сессию у Epic независимо от итога привязки; неудача здесь не меняет
        // итог попытки, только лог.
        yield* killSwitchSession;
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
     * Магазин выключен — сначала прерываем все fiber'ы попыток, которые ведёт
     * этот процесс (ни одного запроса к Epic из них дальше, даже если один из
     * них сейчас спит между опросами или только что получил успешный опрос —
     * `pollFor`/`runLoginAttempt` и сами перепроверяют состояние/настройки,
     * это запасной рубеж, а не единственный), затем все `pending` и `waiting`
     * попытки падают `epicDisabledReason`. Иначе — подхватить новые
     * `pending`-попытки, не больше `MAX_ACTIVE_LOGINS` всего, каждая — свой
     * fiber в scope слоя, отслеживаемый в `active` до своего завершения.
     */
    const processLogins = (settings: EgsSettings) =>
      Effect.gen(function* () {
        if (!settings.enabled) {
          const fibers = [...active.values()];
          active.clear();
          if (fibers.length > 0) yield* Fiber.interruptAll(fibers);
          const failed = yield* EpicRepo.failAllPending(epicDisabledReason);
          if (failed.length > 0)
            yield* Effect.logInfo("Epic logins failed: store disabled", { attempts: failed });
          return;
        }
        const fresh = yield* EpicRepo.pendingLogins(MAX_ACTIVE_LOGINS - active.size, [
          ...active.keys(),
        ]);
        for (const attempt of fresh) {
          const fiber = yield* Effect.forkIn(runLoginAttempt(attempt), scope);
          active.set(attempt.id, fiber);
        }
      }).pipe(logFailure("Picking up Epic logins failed"));

    const retryAt = (now: Date): Date => new Date(now.getTime() + Duration.toMillis(SYNC_RETRY_AFTER));

    /**
     * Одна синхронизация из очереди: `relink` — ничего больше не делаем,
     * аккаунт уже помечен и ждёт новой привязки игроком; любая другая
     * неудача (сеть/5xx/429 у `EpicTokens`/`EpicClient`) откладывает
     * следующую попытку на `SYNC_RETRY_AFTER` (Review Focus 5). Успех
     * отмечает сама `syncLibrary` (`replaceUserEgsGames`). Дефект (не
     * `EpicTokenError`/`EpicError`, например ошибка самого кода) — тоже
     * откладывается на `SYNC_RETRY_AFTER`, а не роняет соседнюю параллельную
     * синхронизацию в том же `Effect.forEach` (Fix round 1, п. 4a); прерывание
     * фибера (выключатель цикла/остановка слоя) пропускается как есть.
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
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logError("Epic sync crashed", Cause.pretty(cause)).pipe(
                Effect.andThen(EpicRepo.markSyncFailed(userId, "defect", retryAt(now))),
              ),
        ),
      );

    const processSyncQueue = (settings: EgsSettings, now: Date) =>
      Effect.gen(function* () {
        if (!settings.enabled) return;
        const queue = yield* EpicRepo.syncQueue(SYNC_CONCURRENCY, now);
        yield* Effect.forEach(queue, (userId) => syncOne(userId, now), {
          concurrency: SYNC_CONCURRENCY,
        });
      }).pipe(logFailure("Processing the Epic sync queue failed"));

    /**
     * Отзывы refresh-токена: `EpicTokens.revoke` (успех = Epic подтвердил или
     * токен уже был мёртв — это она сама превращает `invalidGrant` в успех,
     * сюда такая ошибка не попадает), затем `deleteRevocation`. Сбой
     * (сеть/5xx/429) — строка остаётся в очереди, но следующая попытка не
     * раньше `SYNC_RETRY_AFTER` (`markRevocationRetry`, Fix round 1, п. 2):
     * иначе она долбила бы Epic каждый тик и как самый старый отзыв
     * (`revocations` берёт по `createdAt`) блокировала бы более новые.
     */
    const processRevocations = (settings: EgsSettings, now: Date) =>
      Effect.gen(function* () {
        if (!settings.enabled) return;
        const rows = yield* EpicRepo.revocations(SYNC_CONCURRENCY, now);
        yield* Effect.forEach(
          rows,
          (row) =>
            epicTokens.revoke(row).pipe(
              Effect.andThen(EpicRepo.deleteRevocation(row.id)),
              Effect.catchTag("EpicError", (error) =>
                Effect.logWarning("Epic revocation failed", { errorKind: error.kind }).pipe(
                  Effect.andThen(EpicRepo.markRevocationRetry(row.id, retryAt(now))),
                ),
              ),
            ),
          { concurrency: SYNC_CONCURRENCY },
        );
      }).pipe(logFailure("Processing Epic revocations failed"));

    /** Настройки — один раз за тик (Fix round 1, п. 4d), а не по разу на каждый из трёх шагов. */
    const tick = (now: Date) =>
      Effect.gen(function* () {
        const settings = yield* loadEgsSettings;
        yield* processLogins(settings);
        yield* processSyncQueue(settings, now);
        yield* processRevocations(settings, now);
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
