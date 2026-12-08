// Логгер оркестратора в общую таблицу логов (спека 2026-12-07 «Логи в
// админке», задача 4): все `Effect.log*` вызовы фоновых слоёв (сессии,
// скейлер, хаб агентов, http) помимо консоли пишутся в `logs` c `source:
// "orchestrator"`. Доставка — «как получится»: вставка идёт пачками через
// ограниченный буфер в памяти, переполнение и ошибки вставки строки теряют,
// но не блокируют и не роняют логирующий fiber.
import { insertLogs, type Db, type NewLogRow } from "@cg/db";
import {
  droppedMessage,
  LogBuffer,
  logMessageParts,
  maskSecrets,
  truncateLine,
} from "@cg/rpc";
import {
  Cause,
  Duration,
  Effect,
  Layer,
  Logger,
  LogLevel,
  Option,
  Redacted,
  Schedule,
} from "effect";
import { OrchestratorConfig, type OrchestratorConfigValues } from "../config";
import { fieldsToColumns } from "./ingest";

/**
 * Точные значения секретов конфигурации оркестратора (БД, S3, relay,
 * профили/посев Steam, реестр образов, Selectel) — для `maskSecrets`/
 * `logMessageParts`, тем же способом, что `configSecrets` у агента
 * (`apps/agent/src/logs/LogSink.ts`). Без этого `plainKeyValueRe` всё равно
 * поймал бы `SELECTEL_PASSWORD=…` по форме (review M1), но точный список —
 * страховка на случай, если значение попадёт в лог не в этой форме (ревью,
 * triage T5a).
 */
const configSecrets = (
  config: OrchestratorConfigValues,
): ReadonlyArray<string> => {
  const secrets: Array<string> = [
    Redacted.value(config.databaseUrl),
    Redacted.value(config.relaySecret),
    Redacted.value(config.s3AccessKey),
    Redacted.value(config.s3SecretKey),
    Redacted.value(config.profileKey),
    Redacted.value(config.seedKey),
  ];
  if (Option.isSome(config.registry)) {
    secrets.push(Redacted.value(config.registry.value.password));
  }
  if (Option.isSome(config.selectel)) {
    const selectel = config.selectel.value;
    secrets.push(
      Redacted.value(
        selectel._tag === "Password" ? selectel.password : selectel.token,
      ),
    );
  }
  return secrets;
};

/** Буфер в памяти — не больше стольки строк и стольки байт (спека §DbLogger). */
const BUFFER_MAX_ITEMS = 5000;
const BUFFER_MAX_BYTES = 2 * 1024 * 1024;
/** Раз в сколько писатель сливает буфер в базу. */
const WRITE_INTERVAL = Duration.seconds(1);
/** Не больше стольких строк за один слив — как `LOG_BATCH_MAX_LINES` у агента. */
const WRITE_BATCH_SIZE = 500;
/** Ошибка вставки — в консоль не чаще раза в минуту (висящая база не должна её заспамить). */
const ERROR_LOG_INTERVAL = Duration.minutes(1);
/**
 * Предел последней попытки записи при остановке слоя (фикс по ревью: без
 * этого предела зависшая, но не упавшая база — например, полуоткрытое TCP-
 * соединение при SIGTERM — держит `catchCause`, который реагирует только на
 * уже завершившуюся причину, и остановка `Layer.launch(Server)` не
 * завершается никогда, что противоречит «не блокирует оркестратор».
 */
export const FINAL_WRITE_TIMEOUT = Duration.seconds(3);

/** Грубая оценка размера строки для предела буфера — без похода в JSON.stringify на каждый байт. */
const rowBytes = (row: NewLogRow): number =>
  row.message.length + (row.fields ? JSON.stringify(row.fields).length : 0);

/**
 * Строка таблицы `logs` из одного события `Effect.log*` оркестратора, или
 * `undefined` для уровней ниже `Info` (`Debug`/`Trace` не копим — их и так
 * много, а толку в проде нет). Текст и поля — общий разбор `logMessageParts`
 * (тот же, что у `agent.logs`), затем `maskSecrets`/`truncateLine` на тексте:
 * `logMessageParts` уже маскирует `fields`/`fields.cause`, но не сам текст
 * сообщения — его прячем здесь отдельно. Колонки (`workerId`/`sessionId`/…) —
 * `fieldsToColumns`, как у приёма логов агента (задача 3). `extra` — точные
 * значения секретов конфигурации (`configSecrets`, T5a); по умолчанию пусто
 * (используется напрямую в тестах без конфигурации).
 */
export const toOrchestratorRow = (
  options: Logger.Options<unknown>,
  extra: ReadonlyArray<string> = [],
): NewLogRow | undefined => {
  if (!LogLevel.isGreaterThanOrEqualTo(options.logLevel, "Info")) {
    return undefined;
  }
  const { message, fields } = logMessageParts(
    options.message,
    options.cause,
    extra,
  );
  return {
    at: options.date,
    source: "orchestrator",
    level: options.logLevel as NewLogRow["level"],
    message: truncateLine(maskSecrets(message, extra)),
    fields,
    ...fieldsToColumns(fields),
  };
};

/**
 * Строит логгер и его писателя. Выполняется в скоупе слоя (`Logger.layer`
 * запускает элементы-эффекты в своём скоупе) — `forkScoped`/`addFinalizer`
 * привязаны к этому же скоупу, то есть живут, пока жив `DbLogger.layer`.
 */
const make = Effect.gen(function* () {
  const config = yield* OrchestratorConfig;
  const secrets = configSecrets(config);

  const buffer = new LogBuffer<NewLogRow>({
    maxItems: BUFFER_MAX_ITEMS,
    maxBytes: BUFFER_MAX_BYTES,
    sizeOf: rowBytes,
    dropped: (n) => ({
      at: new Date(),
      source: "orchestrator",
      level: "Warn",
      message: droppedMessage(n),
    }),
  });

  const dbLogger = Logger.make<unknown, void>((options) => {
    const row = toOrchestratorRow(options, secrets);
    if (row !== undefined) buffer.push(row);
  });

  let lastErrorAt = 0;
  const reportFailure = (cause: Cause.Cause<unknown>) =>
    Effect.sync(() => {
      const now = Date.now();
      if (now - lastErrorAt < Duration.toMillis(ERROR_LOG_INTERVAL)) return;
      lastErrorAt = now;
      console.error(
        "[DbLogger] insert в logs не прошёл:",
        maskSecrets(Cause.pretty(cause)),
      );
    });

  /**
   * Один слив буфера. Строки, не записанные из-за ошибки, не возвращаются в
   * буфер (`putBack`) — спека: доставка «как получится», при сбое строки
   * выбрасываются, а не накапливаются бесконечно поверх новых. Работает с
   * `Logger.CurrentLoggers = { Logger.defaultLogger }` — иначе собственные
   * строки писателя (в т. ч. из `reportFailure`) снова попадут в тот же
   * буфер, который он сам же сливает (самоподкачка).
   */
  const writeOnce = Effect.gen(function* () {
    const rows = buffer.take(WRITE_BATCH_SIZE);
    if (rows.length === 0) return;
    yield* insertLogs(rows).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : reportFailure(cause),
      ),
    );
  }).pipe(
    Effect.provideService(
      Logger.CurrentLoggers,
      new Set([Logger.defaultLogger]),
    ),
  );

  yield* writeOnce.pipe(
    Effect.repeat(Schedule.spaced(WRITE_INTERVAL)),
    Effect.forkScoped,
  );
  // При остановке слоя — последняя попытка записи накопленного (лучшее
  // усилие: одна попытка, без повторов), но не дольше FINAL_WRITE_TIMEOUT —
  // `catchCause` внутри `writeOnce` реагирует только на уже завершившуюся
  // причину, а зависшая (не упавшая) вставка никогда её не даёт; `timeoutOption`
  // молча прерывает попытку по истечении срока, и остановка слоя не висит.
  yield* Effect.addFinalizer(() =>
    writeOnce.pipe(Effect.timeoutOption(FINAL_WRITE_TIMEOUT), Effect.asVoid),
  );

  return dbLogger;
});

/**
 * Слой логгера оркестратора: подключается в `main.ts` поверх `Db.layer` и
 * оборачивает фоновые слои (`Sessions`/`CloudScaler`/`AgentHub`/http) —
 * `mergeWithExisting: true` оставляет и консольный вывод. Требует
 * `OrchestratorConfig` (T5a — точный список секретов для `maskSecrets`), уже
 * подаётся в `main.ts` общим `Layer.provide(OrchestratorConfig.layer)` на
 * всё дерево `Server`.
 */
export const layer: Layer.Layer<never, never, Db | OrchestratorConfig> =
  Logger.layer([make], {
    mergeWithExisting: true,
  });
