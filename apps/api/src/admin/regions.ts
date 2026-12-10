// Нарушения ограничений различаются по имени constraint'а на самой записи:
// предварительный `select` два одновременных запроса прошли бы оба.
import { Db, regions, REGION_CODE_PATTERN, workers } from "@cg/db";
import type { AdminRegion } from "@cg/rpc";
import { asc, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { violatedConstraint } from "../dbErrors";

const CODE_UNIQUE_CONSTRAINT = "regions_code_key";
const WORKERS_REGION_ID_FK_CONSTRAINT = "workers_region_id_regions_id_fkey";

export const listRegions = (): Effect.Effect<Array<AdminRegion>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Не коррелированный подзапрос: у `workers` своя колонка `id`, и
    // неквалифицированное имя цеплялось бы к ней.
    return yield* db
      .select({
        id: regions.id,
        code: regions.code,
        name: regions.name,
        position: regions.position,
        workers: sql<number>`count(${workers.id})::int`,
      })
      .from(regions)
      .leftJoin(workers, eq(workers.regionId, regions.id))
      .groupBy(regions.id, regions.code, regions.name, regions.position)
      .orderBy(asc(regions.position), asc(regions.name));
  }).pipe(Effect.orDie);

export const createRegion = (
  code: string,
  name: string,
): Effect.Effect<AdminRegion | "codeTaken" | "invalid", never, Db> =>
  Effect.gen(function* () {
    if (!REGION_CODE_PATTERN.test(code)) return "invalid" as const;
    const db = yield* Db;
    return yield* db
      .insert(regions)
      .values({ code, name })
      .returning({
        id: regions.id,
        code: regions.code,
        name: regions.name,
        position: regions.position,
      })
      .pipe(
        Effect.map(([row]) => ({ ...row!, workers: 0 }) as AdminRegion),
        Effect.catch((error) =>
          violatedConstraint(error) === CODE_UNIQUE_CONSTRAINT
            ? Effect.succeed("codeTaken" as const)
            : Effect.die(error),
        ),
      );
  });

export const updateRegion = (
  id: string,
  name: string,
  position: number,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(regions)
      .set({ name, position })
      .where(eq(regions.id, id))
      .returning({ id: regions.id });
    return updated.length > 0 ? ("ok" as const) : ("notFound" as const);
  }).pipe(Effect.orDie);

/**
 * Регион с серверами ловится по `on delete restrict` на самом `delete`: отдельную
 * проверку обходит конкурентный `admin.workers.setRegion`.
 */
export const deleteRegion = (
  id: string,
): Effect.Effect<"ok" | "notEmpty" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .delete(regions)
      .where(eq(regions.id, id))
      .returning({ id: regions.id })
      .pipe(
        Effect.map((rows) =>
          rows.length > 0 ? ("ok" as const) : ("notFound" as const),
        ),
        Effect.catch((error) =>
          violatedConstraint(error) === WORKERS_REGION_ID_FK_CONSTRAINT
            ? Effect.succeed("notEmpty" as const)
            : Effect.die(error),
        ),
      );
  });
