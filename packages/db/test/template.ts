// Шаблон тестовой базы: миграции прогоняются один раз в базу cg_template_<хеш миграций>,
// а каждая тестовая база создаётся копией шаблона через CREATE DATABASE … TEMPLATE.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted } from "effect";
import type { SqlError } from "effect/sql/SqlError";
import { Db } from "../src/Db";
import {
  type MigrationError,
  migrationsFolder,
  runMigrations,
} from "../src/migrate";

const TEMPLATE_PREFIX = "cg_template_";

/**
 * Ключ advisory lock для сборки шаблона. Один на все хеши: пока лок держит
 * сборщик, найденная `…_build` — остаток упавшей сборки, а не чужая сборка
 * в процессе, и её можно удалить вместе с шаблонами старых миграций.
 */
const BUILD_LOCK_KEY = 7_316_401_529;

/** URL той же базы-сервера, но с другим именем базы. */
export const withDatabase = (
  serverUrl: Redacted.Redacted<string>,
  database: string,
) => {
  const url = new URL(Redacted.value(serverUrl));
  url.pathname = `/${database}`;
  return Redacted.make(url.toString());
};

const listFiles = (dir: string, prefix = ""): ReadonlyArray<string> =>
  readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((entry) =>
      entry.isDirectory()
        ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`],
    );

let cachedName: string | undefined;

/** Имя шаблона для текущего содержимого каталога миграций (считается один раз на процесс). */
const templateName = (): string => {
  if (cachedName === undefined) {
    const hash = createHash("sha256");
    for (const file of listFiles(migrationsFolder)) {
      hash.update(file).update("\0");
      hash.update(readFileSync(join(migrationsFolder, file))).update("\0");
    }
    cachedName = `${TEMPLATE_PREFIX}${hash.digest("hex").slice(0, 16)}`;
  }
  return cachedName;
};

type Admin = PgClient.PgClient;

const databaseExists = (admin: Admin, name: string) =>
  admin
    .unsafe<{ readonly datname: string }>(
      "SELECT datname FROM pg_database WHERE datname = $1",
      [name],
    )
    .pipe(Effect.map((rows) => rows.length > 0));

/** Прогоняет миграции в базу `database`; пул закрывается до выхода. */
const migrateDatabase = (
  serverUrl: Redacted.Redacted<string>,
  database: string,
) =>
  Effect.scoped(
    Layer.build(
      Layer.effectDiscard(runMigrations).pipe(
        Layer.provide(Db.layerFromPgClient),
        Layer.provide(
          PgClient.layerFrom(
            PgClient.make({ url: withDatabase(serverUrl, database) }),
          ),
        ),
      ),
    ),
  );

/**
 * Собирает шаблон под advisory lock. Готовность — само имя шаблона: миграции
 * идут в базу `<шаблон>_build`, и только после них она переименовывается.
 * Упавшая посреди миграций сборка оставляет лишь `_build`, которую удалит
 * следующий сборщик.
 */
const buildTemplate = (
  admin: Admin,
  serverUrl: Redacted.Redacted<string>,
  name: string,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      // Сессионный лок на единственном соединении admin: снимется и при падении процесса.
      yield* Effect.acquireRelease(
        admin.unsafe("SELECT pg_advisory_lock($1)", [BUILD_LOCK_KEY]),
        () =>
          admin
            .unsafe("SELECT pg_advisory_unlock($1)", [BUILD_LOCK_KEY])
            .pipe(Effect.orDie),
      );
      if (yield* databaseExists(admin, name)) return;

      const stale = yield* admin.unsafe<{ readonly datname: string }>(
        "SELECT datname FROM pg_database WHERE starts_with(datname, $1) AND datname <> $2",
        [TEMPLATE_PREFIX, name],
      );
      for (const { datname } of stale) {
        // Имена из pg_database с нашим префиксом состоят из [a-z0-9_].
        yield* admin.unsafe(
          `DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`,
        );
      }

      const build = `${name}_build`;
      yield* admin.unsafe(`CREATE DATABASE "${build}"`);
      yield* migrateDatabase(serverUrl, build);
      // Без подключений к шаблону его не трогает и autovacuum, а копирование
      // не упадёт с «source database is being accessed by other users».
      yield* admin.unsafe(
        `ALTER DATABASE "${build}" WITH ALLOW_CONNECTIONS false`,
      );
      yield* admin.unsafe(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1",
        [build],
      );
      yield* admin.unsafe(`ALTER DATABASE "${build}" RENAME TO "${name}"`);
    }),
  );

/**
 * Создаёт базу `database` копией готового шаблона (собирает его, если нужно).
 * `admin` — клиент на одном соединении к служебной базе: на нём держится
 * advisory lock сборки. Если шаблон удалили между проверкой и копированием
 * (его заменил сборщик с другими миграциями), собирает заново.
 */
export const createFromTemplate = (
  admin: Admin,
  serverUrl: Redacted.Redacted<string>,
  database: string,
): Effect.Effect<void, SqlError | MigrationError> => {
  const name = templateName();
  const attempt = (
    left: number,
  ): Effect.Effect<void, SqlError | MigrationError> =>
    Effect.gen(function* () {
      if (!(yield* databaseExists(admin, name))) {
        yield* buildTemplate(admin, serverUrl, name);
      }
      yield* admin
        .unsafe(`CREATE DATABASE "${database}" TEMPLATE "${name}"`)
        .pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (left > 0 && !(yield* databaseExists(admin, name))) {
                return yield* attempt(left - 1);
              }
              return yield* Effect.fail(error);
            }),
          ),
        );
    });
  return attempt(2);
};
