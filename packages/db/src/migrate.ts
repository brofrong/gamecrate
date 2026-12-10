import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import { Effect, Schema } from "effect";
import { Db } from "./Db";

export const migrationsFolder = fileURLToPath(
  new URL("../migrations", import.meta.url),
);

export class MigrationError extends Schema.TaggedError<MigrationError>()(
  "MigrationError",
  {
    cause: Schema.Defect(),
  },
) {}

export const runMigrations: Effect.Effect<void, MigrationError, Db> =
  Effect.gen(function* () {
    const db = yield* Db;
    // migrate() читает файлы синхронно — его ошибки бросаются, а не идут в канал Effect.
    const migration = yield* Effect.try({
      try: () => migrate(db, { migrationsFolder }),
      catch: (cause) => new MigrationError({ cause }),
    });
    yield* migration.pipe(
      Effect.mapError((cause) => new MigrationError({ cause })),
    );
  });
