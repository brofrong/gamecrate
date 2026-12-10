// По `connection_log.txt` агент узнаёт, вошёл ли клиент Steam. Установщику вход
// обязателен, сессия при непринятом посеянном входе только пишет предупреждение.
import { Clock, Duration, Effect } from "effect";
import { STEAM_DIR } from "../Overlay";

export const CONNECTION_LOG = `${STEAM_DIR}/logs/connection_log.txt`;

/** Принятый вход: `RecvMsgClientLogOnResponse() : [U:1:…] 'OK'` одной строкой (иначе код отказа). */
export const STEAM_LOGON_OK = /RecvMsgClientLogOnResponse\(\).*'OK'/;

/**
 * Попытка входа. До неё `steamLoginTimeoutSeconds` не считается: клиент ещё
 * готовит своё UI, а не ждёт ответа сервера. `LogOn() called` — подключения ещё
 * нет; `Logging on [U:` — уже стадия входа.
 */
export const STEAM_LOGON_ATTEMPT = /LogOn\(\) called|Logging on \[U:/;

/**
 * Сколько ждать попытки входа от первых строк журнала, прежде чем считать клиент
 * застрявшим в окне входа. На части железа UI Steam зовёт `LogOn()` лишь через
 * ~80 с после первых строк, дольше `steamLoginTimeoutSeconds`.
 */
export const STEAM_CLIENT_START_TIMEOUT = Duration.minutes(5);

/** Журнал дописывается, а не перезаписывается: строки до `offset` (байты) — от прошлых запусков клиента. */
export const connectionLogTail = (offset: number) => [
  "tail",
  "-c",
  `+${offset + 1}`,
  CONNECTION_LOG,
];

/**
 * `noLog` — журнал так и не пошёл: клиент не дошёл до подключения, это не отказ
 * во входе. `notAccepted` — клиент не попытался войти или сервер не ответил `'OK'` вовремя.
 */
export type SteamLogonOutcome = "ok" | "noLog" | "notAccepted";

/**
 * Три фазы: до первых строк журнала (клиент пишет его, только закончив
 * bootstrap и самообновление) — `logTimeout`; до попытки входа —
 * `STEAM_CLIENT_START_TIMEOUT`; от попытки до ответа сервера — `loginTimeout`.
 * `'OK'` в любой фазе — сразу `ok`.
 */
export const awaitSteamLogon = <E, R>(options: {
  readonly read: Effect.Effect<string, E, R>;
  readonly poll: Duration.Input;
  readonly logTimeout: Duration.Input;
  readonly loginTimeout: Duration.Input;
}): Effect.Effect<SteamLogonOutcome, E, R> =>
  Effect.gen(function* () {
    const { read, poll } = options;
    const startedAt = yield* Clock.currentTimeMillis;
    let stdout = yield* read;
    while (stdout === "") {
      const now = yield* Clock.currentTimeMillis;
      if (now - startedAt >= Duration.toMillis(options.logTimeout))
        return "noLog" as const;
      yield* Effect.sleep(poll);
      stdout = yield* read;
    }
    const bytesAt = yield* Clock.currentTimeMillis;
    if (STEAM_LOGON_OK.test(stdout)) return "ok" as const;
    while (!STEAM_LOGON_ATTEMPT.test(stdout)) {
      const now = yield* Clock.currentTimeMillis;
      if (now - bytesAt >= Duration.toMillis(STEAM_CLIENT_START_TIMEOUT))
        return "notAccepted" as const;
      yield* Effect.sleep(poll);
      stdout = yield* read;
      if (STEAM_LOGON_OK.test(stdout)) return "ok" as const;
    }
    return yield* Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(poll);
        if (STEAM_LOGON_OK.test(yield* read)) return "ok" as const;
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: options.loginTimeout,
        orElse: () => Effect.succeed("notAccepted" as const),
      }),
    );
  });
