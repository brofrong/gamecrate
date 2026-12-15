// `Effect.log*` пишется в таблицу `logs` (`source: "orchestrator"`) через
// `DbLogger.layer`, переполнение и ошибки вставки не блокируют и не роняют
// логирующий fiber.
import { describe, expect, it } from "bun:test";
import { Db, type Database, logs } from "@cg/db";
import { DbTest } from "@cg/db/test";
import { Cause, Duration, Effect, Layer, References } from "effect";
import * as DbLogger from "../../src/logs/DbLogger";
import { TestOrchestratorConfig, testRelaySecret } from "../support";

/** Прогоняет тест с реальной временной БД и настоящим `DbLogger.layer` сверху. */
const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
  Effect.runPromise(
    Effect.scoped(
      eff.pipe(
        Effect.provide(DbLogger.layer),
        Effect.provide(TestOrchestratorConfig),
        Effect.provide(DbTest),
      ),
    ),
  );

/** Ждёт появления строки лога по условию — писатель сливает буфер раз в секунду. */
const waitForRow = (
  db: Database,
  predicate: (row: typeof logs.$inferSelect) => boolean,
  timeoutMs = 2000,
) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const rows = yield* db.select().from(logs);
      const found = rows.find(predicate);
      if (found) return found;
      if (Date.now() > deadline) {
        throw new Error("timeout waiting for a log row");
      }
      yield* Effect.sleep(Duration.millis(50));
    }
  });

describe("DbLogger", () => {
  it("Effect.logInfo with fields lands in logs with columns", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* Effect.logInfo("Cloud server ordered", {
          name: "sel-abcdef",
          workerId: "sel-abcdef",
        });
        const row = yield* waitForRow(
          db,
          (r) => r.message === "Cloud server ordered",
        );
        expect(row.source).toBe("orchestrator");
        expect(row.level).toBe("Info");
        expect(row.cloudServer).toBe("sel-abcdef");
        expect((row.fields as Record<string, unknown> | null)?.name).toBe(
          "sel-abcdef",
        );
      }).pipe(Effect.provideService(References.MinimumLogLevel, "Info")),
    ));

  it("debug lines are not stored", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        // MinimumLogLevel опущен до Debug — иначе строку отфильтровал бы сам
        // fiber ещё до логгера, и тест проверял бы не ту фильтрацию.
        yield* Effect.logDebug("should not be stored");
        yield* Effect.logInfo("sentinel-after-debug");
        // Дожидаемся строки-часового — значит писатель уже сливал буфер хотя
        // бы раз, и debug-строка, если бы её сохранили, уже была бы в базе.
        yield* waitForRow(db, (r) => r.message === "sentinel-after-debug");
        const rows = yield* db.select().from(logs);
        expect(rows.some((r) => r.message === "should not be stored")).toBe(
          false,
        );
      }).pipe(Effect.provideService(References.MinimumLogLevel, "Debug")),
    ));

  it("logError with cause stores the pretty cause in fields", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* Effect.logError(
          "Steam login attempt crashed",
          Cause.fail(new Error("boom")),
        );
        const row = yield* waitForRow(
          db,
          (r) => r.message === "Steam login attempt crashed",
        );
        expect(row.level).toBe("Error");
        const fields = row.fields as Record<string, unknown> | null;
        expect(typeof fields?.cause).toBe("string");
        expect(fields?.cause as string).toContain("boom");
      }).pipe(Effect.provideService(References.MinimumLogLevel, "Info")),
    ));

  it("masks an exact config secret value even outside key=value shape (T5a)", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        // Не форма `ключ=значение`/`"ключ":"значение"` — ловится только точным
        // значением из конфига (`configSecrets`), а не regex по форме (`plainKeyValueRe`):
        // без точного списка эта строка осталась бы незамаскированной.
        yield* Effect.logInfo(
          `relay handshake failed, saw ${testRelaySecret} in the header`,
        );
        const row = yield* waitForRow(db, (r) =>
          r.message.startsWith("relay handshake failed"),
        );
        expect(row.message).not.toContain(testRelaySecret);
        expect(row.message).toContain("***");
      }).pipe(Effect.provideService(References.MinimumLogLevel, "Info")),
    ));

  it("masks the own games bucket key and presigned link signatures", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* Effect.logInfo(
          "package fetch failed: key test-own-games-secret, https://s3.game.example.ru/cg-own-games/p.tar.gz?X-Amz-Signature=cafe0123abcd",
        );
        const row = yield* waitForRow(db, (r) =>
          r.message.startsWith("package fetch failed"),
        );
        expect(row.message).not.toContain("test-own-games-secret");
        expect(row.message).not.toContain("cafe0123abcd");
      }).pipe(Effect.provideService(References.MinimumLogLevel, "Info")),
    ));

  it("a failing insert drops lines and does not recurse", async () => {
    // Db, у которого вставка всегда падает (дефект, не зависание): писатель не должен
    // сам порождать логи, которые снова попадают в тот же буфер (самоподкачка дала бы
    // тысячи вызовов insert вместо единиц по числу тиков писателя).
    const insertCalls: Array<number> = [];
    const fakeDb = {
      insert: () => ({
        values: (rows: ReadonlyArray<unknown>) =>
          Effect.sync(() => {
            insertCalls.push(rows.length);
          }).pipe(Effect.andThen(Effect.die(new Error("insert always fails")))),
      }),
    } as unknown as Database;

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          for (let i = 0; i < 10_000; i++) {
            yield* Effect.logInfo(`line ${i}`);
          }
          // Даёт писателю несколько тиков (раз в секунду) на попытки слива.
          yield* Effect.sleep(Duration.millis(2500));
        }).pipe(
          Effect.provideService(References.MinimumLogLevel, "Info"),
          Effect.provide(DbLogger.layer),
          Effect.provide(TestOrchestratorConfig),
          Effect.provide(Layer.succeed(Db, fakeDb)),
        ),
      ),
    );

    const totalRows = insertCalls.reduce((sum, n) => sum + n, 0);
    // Буфер ограничен 5000 строками — сумма всех извлечённых пачек не может
    // превысить то, что физически было в буфере.
    expect(totalRows).toBeLessThanOrEqual(5000);
    // Вызовов insert — по числу тиков писателя (несколько), а не тысячи: если
    // бы собственные логи писателя (ошибка вставки) попадали в очередь, их
    // пришлось бы сливать снова и снова, разгоняя число вызовов.
    expect(insertCalls.length).toBeLessThanOrEqual(20);
  });

  it("writer never blocks the logging fiber", async () => {
    // Db, у которого вставка висит вечно — проверяет, что лог-вызовы кладут
    // строку в буфер синхронно и не ждут писателя. Слой намеренно не
    // останавливается (`Effect.runFork`, без ожидания закрытия scope):
    // финализатор DbLogger.layer («последняя попытка записи» при остановке)
    // сам обратился бы к тому же зависшему insert и никогда не завершился
    // бы — тест проверяет только логирующий путь, а не остановку с висящей
    // базой.
    const fakeDb = {
      insert: () => ({ values: () => Effect.never }),
    } as unknown as Database;

    let elapsedMs: number | undefined;
    Effect.runFork(
      Effect.gen(function* () {
        const start = performance.now();
        for (let i = 0; i < 100; i++) {
          yield* Effect.logInfo(`fast ${i}`);
        }
        elapsedMs = performance.now() - start;
      }).pipe(
        Effect.provideService(References.MinimumLogLevel, "Info"),
        Effect.provide(DbLogger.layer),
        Effect.provide(TestOrchestratorConfig),
        Effect.provide(Layer.succeed(Db, fakeDb)),
      ),
    );

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(elapsedMs).toBeDefined();
    expect(elapsedMs as number).toBeLessThan(100);
  });

  it("the final write at shutdown is bounded by a timeout", async () => {
    // База, у которой insert зависает (не падает): финализатор DbLogger.layer
    // («последняя попытка записи») не должен держать закрытие скоупа слоя (а значит
    // и остановку оркестратора) дольше DbLogger.FINAL_WRITE_TIMEOUT.
    const fakeDb = {
      insert: () => ({ values: () => Effect.never }),
    } as unknown as Database;

    const start = performance.now();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.logInfo("shutdown-timeout-line");
        }).pipe(
          Effect.provideService(References.MinimumLogLevel, "Info"),
          Effect.provide(DbLogger.layer),
          Effect.provide(TestOrchestratorConfig),
          Effect.provide(Layer.succeed(Db, fakeDb)),
        ),
      ),
    );
    const elapsed = performance.now() - start;
    // Запас сверх самого таймаута — на интерпретацию/запуск, не на ожидание.
    expect(elapsed).toBeLessThan(
      Duration.toMillis(DbLogger.FINAL_WRITE_TIMEOUT) + 1000,
    );
  });
});
