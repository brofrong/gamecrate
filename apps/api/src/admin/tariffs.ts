// Занятое имя тарифа ловится на самом `insert`/`update` через `violatedConstraint`:
// отдельный `select` перед записью оставил бы гонку.
// «Тариф по умолчанию нельзя архивировать» — проверка в коде, не ограничение БД,
// поэтому строка читается `for("update")`.
import {
  Db,
  FALLBACK_TARIFF,
  hourPacks,
  tariffs,
  type TariffRow,
} from "@cg/db";
import type { HourPack, HourPackInput, Tariff, TariffInput } from "@cg/rpc";
import { asc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { violatedConstraint } from "../dbErrors";

/** Инлайн `.unique()` в схеме. */
const TARIFF_NAME_UNIQUE_CONSTRAINT = "tariffs_name_key";

export const toTariff = (row: TariffRow): Tariff => ({
  id: row.id,
  name: row.name,
  priceRub: row.priceRub,
  queuePriority: row.queuePriority,
  monthlyMinutes: row.monthlyMinutes,
  rollover: row.rollover,
  maxResolution: row.maxResolution,
  maxBitrateMbps: row.maxBitrateMbps,
  maxSessionMinutes: row.maxSessionMinutes,
  isDefault: row.isDefault,
  archived: row.archivedAt !== null,
});

export const listTariffs = (): Effect.Effect<Array<Tariff>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select()
      .from(tariffs)
      .orderBy(asc(tariffs.queuePriority), asc(tariffs.name));
    return rows.map(toTariff);
  }).pipe(Effect.orDie);

export const createTariff = (
  input: TariffInput,
): Effect.Effect<"ok" | "duplicate", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .insert(tariffs)
      .values({ id: crypto.randomUUID(), ...input })
      .pipe(
        Effect.as("ok" as const),
        Effect.catch((error) =>
          violatedConstraint(error) === TARIFF_NAME_UNIQUE_CONSTRAINT
            ? Effect.succeed("duplicate" as const)
            : Effect.die(error),
        ),
      );
  });

/** `isDefault`/`archived` меняют только `setDefaultTariff`/`setArchivedTariff`. */
export const updateTariff = (
  id: string,
  input: TariffInput,
): Effect.Effect<"ok" | "duplicate" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db
      .update(tariffs)
      .set(input)
      .where(eq(tariffs.id, id))
      .returning({ id: tariffs.id })
      .pipe(
        Effect.map((rows) =>
          rows.length > 0 ? ("ok" as const) : ("notFound" as const),
        ),
        Effect.catch((error) =>
          violatedConstraint(error) === TARIFF_NAME_UNIQUE_CONSTRAINT
            ? Effect.succeed("duplicate" as const)
            : Effect.die(error),
        ),
      );
  });

/**
 * Первый `for("update")` на текущем тарифе по умолчанию сериализует конкурентные
 * вызовы: второй ждёт коммита первого, и его `update ... where is_default`
 * под READ COMMITTED видит уже нового дефолтного. Без этого лока второй вызов
 * упадёт на частичном уникальном индексе `tariffs_default_idx`. Снаружи транзакции не
 * бывает ни нуля, ни двух тарифов по умолчанию.
 */
export const setDefaultTariff = (
  id: string,
): Effect.Effect<"ok" | "archived" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        yield* db
          .select({ id: tariffs.id })
          .from(tariffs)
          .where(eq(tariffs.isDefault, true))
          .for("update");

        const [row] = yield* db
          .select({ archivedAt: tariffs.archivedAt })
          .from(tariffs)
          .where(eq(tariffs.id, id))
          .for("update");
        if (row === undefined) return "notFound" as const;
        if (row.archivedAt !== null) return "archived" as const;

        yield* db
          .update(tariffs)
          .set({ isDefault: false })
          .where(eq(tariffs.isDefault, true));
        yield* db
          .update(tariffs)
          .set({ isDefault: true })
          .where(eq(tariffs.id, id));
        return "ok" as const;
      }),
    );
  }).pipe(Effect.orDie);

export const setArchivedTariff = (
  id: string,
  archived: boolean,
  now: Date,
): Effect.Effect<"ok" | "isDefault" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [row] = yield* db
          .select({ isDefault: tariffs.isDefault })
          .from(tariffs)
          .where(eq(tariffs.id, id))
          .for("update");
        if (row === undefined) return "notFound" as const;
        if (archived && row.isDefault) return "isDefault" as const;

        yield* db
          .update(tariffs)
          .set({ archivedAt: archived ? now : null })
          .where(eq(tariffs.id, id));
        return "ok" as const;
      }),
    );
  }).pipe(Effect.orDie);

/**
 * `FALLBACK_TARIFF` действует, когда строки по умолчанию нет (админка может
 * удалить её без замены); у него нет строки в `tariffs`, поэтому `toTariff` не подходит.
 */
export const loadEffectiveTariff = (
  tariffId: string,
): Effect.Effect<Tariff, never, Db> =>
  Effect.gen(function* () {
    if (tariffId === FALLBACK_TARIFF.id) {
      return {
        id: FALLBACK_TARIFF.id,
        name: FALLBACK_TARIFF.name,
        priceRub: null,
        queuePriority: FALLBACK_TARIFF.queuePriority,
        monthlyMinutes: FALLBACK_TARIFF.monthlyMinutes,
        rollover: FALLBACK_TARIFF.rollover,
        maxResolution: FALLBACK_TARIFF.maxResolution,
        maxBitrateMbps: FALLBACK_TARIFF.maxBitrateMbps,
        maxSessionMinutes: FALLBACK_TARIFF.maxSessionMinutes,
        isDefault: true,
        archived: false,
      };
    }
    const db = yield* Db;
    // `tariffId` из выдачи или тарифа по умолчанию, обе ссылаются на `tariffs` по FK.
    const [row] = yield* db
      .select()
      .from(tariffs)
      .where(eq(tariffs.id, tariffId))
      .limit(1);
    return toTariff(row!);
  }).pipe(Effect.orDie);

export const toHourPack = (row: typeof hourPacks.$inferSelect): HourPack => ({
  id: row.id,
  name: row.name,
  minutes: row.minutes,
  priceRub: row.priceRub,
  archived: row.archivedAt !== null,
});

/** Имя пакета, в отличие от тарифа, не уникально. */
export const listHourPacks = (): Effect.Effect<Array<HourPack>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .select()
      .from(hourPacks)
      .orderBy(asc(hourPacks.name));
    return rows.map(toHourPack);
  }).pipe(Effect.orDie);

export const createHourPack = (
  input: HourPackInput,
): Effect.Effect<"ok", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.insert(hourPacks).values({ id: crypto.randomUUID(), ...input });
    return "ok" as const;
  }).pipe(Effect.orDie);

export const updateHourPack = (
  id: string,
  input: HourPackInput,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(hourPacks)
      .set(input)
      .where(eq(hourPacks.id, id))
      .returning({ id: hourPacks.id });
    return updated.length > 0 ? ("ok" as const) : ("notFound" as const);
  }).pipe(Effect.orDie);

export const setArchivedHourPack = (
  id: string,
  archived: boolean,
  now: Date,
): Effect.Effect<"ok" | "notFound", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const updated = yield* db
      .update(hourPacks)
      .set({ archivedAt: archived ? now : null })
      .where(eq(hourPacks.id, id))
      .returning({ id: hourPacks.id });
    return updated.length > 0 ? ("ok" as const) : ("notFound" as const);
  }).pipe(Effect.orDie);
