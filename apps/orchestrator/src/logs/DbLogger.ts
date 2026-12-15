// Логгер оркестратора в таблицу `logs` (`source: "orchestrator"`) помимо консоли. Доставка
// «как получится»: пачки через ограниченный буфер в памяти; переполнение и ошибки вставки
// теряют строки, но не блокируют и не роняют логирующий fiber.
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
 * Точные значения секретов конфигурации для `maskSecrets`/`logMessageParts`, как
 * `configSecrets` агента (`apps/agent/src/logs/LogSink.ts`). `plainKeyValueRe` ловит
 * `SELECTEL_PASSWORD=…` только по форме; точный список — на случай другой формы.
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
  if (Option.isSome(config.ownGamesS3)) {
    const ownGames = config.ownGamesS3.value;
    secrets.push(
      Redacted.value(ownGames.accessKey),
      Redacted.value(ownGames.secretKey),
    );
  }
  return secrets;
};

/** Пределы буфера в памяти: сверх них строки теряются. */
const BUFFER_MAX_ITEMS = 5000;
const BUFFER_MAX_BYTES = 2 * 1024 * 1024;
const WRITE_INTERVAL = Duration.seconds(1);
/** Не больше стольких строк за один слив — как `LOG_BATCH_MAX_LINES` у агента. */
const WRITE_BATCH_SIZE = 500;
/** Ошибка вставки — в консоль не чаще раза в минуту (висящая база не должна её заспамить). */
const ERROR_LOG_INTERVAL = Duration.minutes(1);
/**
 * Предел последней записи при остановке слоя: зависшая, но не упавшая база (полуоткрытое TCP
 * при SIGTERM) не даёт `catchCause` причины, и остановка `Layer.launch(Server)` висела бы вечно.
 */
export const FINAL_WRITE_TIMEOUT = Duration.seconds(3);

/** Грубая оценка размера строки для предела буфера — без похода в JSON.stringify на каждый байт. */
const rowBytes = (row: NewLogRow): number =>
  row.message.length + (row.fields ? JSON.stringify(row.fields).length : 0);

/**
 * `undefined` для уровней ниже `Info` (`Debug`/`Trace` в проде не нужны). `logMessageParts`
 * маскирует `fields`/`fields.cause`, но не текст сообщения — его маскируем здесь. `extra` —
 * точные секреты конфигурации (`configSecrets`); пусто в тестах без конфигурации.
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
 * `Logger.layer` запускает элементы-эффекты в скоупе слоя, поэтому `forkScoped`/`addFinalizer`
 * живут, пока жив `DbLogger.layer`.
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
   * Строки, не записанные из-за ошибки, в буфер не возвращаются: иначе они копились бы поверх
   * новых. `CurrentLoggers = { defaultLogger }` — иначе собственные строки писателя (в т. ч.
   * `reportFailure`) попадали бы в тот же буфер (самоподкачка).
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
  // Одна попытка дописать накопленное при остановке, не дольше FINAL_WRITE_TIMEOUT.
  yield* Effect.addFinalizer(() =>
    writeOnce.pipe(Effect.timeoutOption(FINAL_WRITE_TIMEOUT), Effect.asVoid),
  );

  return dbLogger;
});

/** `mergeWithExisting: true` оставляет и консольный вывод. */
export const layer: Layer.Layer<never, never, Db | OrchestratorConfig> =
  Logger.layer([make], {
    mergeWithExisting: true,
  });
