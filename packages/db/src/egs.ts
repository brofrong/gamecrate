// Каталог Epic Games Store, настройки магазина и EGS-часть библиотек игроков.
import {
  EGS_APP_ID_MAX,
  EGS_APP_ID_MIN,
  EgsSettings,
  egsNotRunnableReason,
  egsSettingsKey,
  withEgsSettingsDefaults,
} from "@cg/rpc";
import { between, eq, inArray, notInArray, and, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { Db } from "./Db";
import { egsGames, epicAccounts, games, settings, userGames } from "./schema";

/** Нет, если известен только манифест сборки; тогда upsert их не трогает. */
export type EgsCatalogFields = {
  readonly title: string;
  readonly description: string | null;
  readonly developer: string | null;
  readonly coverUrl: string | null;
  readonly heroUrl: string | null;
  readonly thirdParty: string | null;
};

/** Манифест `Live` и, если брали, карточка каталога; ключ upsert — `appName`. */
export type EgsGameUpsert = {
  readonly appName: string;
  readonly namespace: string;
  readonly catalogItemId: string;
  readonly buildVersion: string;
  readonly catalog?: EgsCatalogFields;
};

const decodeEgsSettings = Schema.decodeUnknownEffect(EgsSettings);

const defaultEgsSettings: EgsSettings = withEgsSettingsDefaults(null);

/**
 * Записи нет или она не проходит схему — значения по умолчанию; недостающие поля
 * старой записи дополняются ими же.
 */
export const loadEgsSettings: Effect.Effect<EgsSettings, never, Db> =
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, egsSettingsKey))
      .pipe(Effect.orDie);
    if (row === undefined) return defaultEgsSettings;
    return yield* decodeEgsSettings(withEgsSettingsDefaults(row.value)).pipe(
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning(
            "Stored EGS settings are invalid, using defaults",
            String(error),
          ),
          defaultEgsSettings,
        ),
      ),
    );
  });

/** Значение уже проверено схемой RPC. */
export const saveEgsSettings = (
  value: EgsSettings,
): Effect.Effect<EgsSettings, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    // Ровно поля схемы: лишние ключи payload в БД не попадают.
    const stored: EgsSettings = { enabled: value.enabled };
    yield* db
      .insert(settings)
      .values({ key: egsSettingsKey, value: stored })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: stored, updatedAt: new Date() },
      })
      .pipe(Effect.orDie);
    return stored;
  });

/**
 * Новый `appName` получает `appId` из `egs_app_id_seq`. Без `catalog` каталожные
 * поля и `catalogFetchedAt` не трогаются. Гонка двух upsert'ов одного `appName`
 * сходится к одной строке и одному `appId`; дырки в последовательности допустимы.
 */
export const upsertEgsGames = (
  entries: ReadonlyArray<EgsGameUpsert>,
  now: Date,
): Effect.Effect<ReadonlyMap<string, number>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const result = new Map<string, number>();
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        for (const entry of entries) {
          const title = entry.catalog?.title ?? entry.appName;
          // FK `egs_games → games` проверяется немедленно, поэтому строка `games`
          // для нового `appName` заводится до вставки `egs_games`.
          const [existing] = yield* tx
            .select({ appId: egsGames.appId })
            .from(egsGames)
            .where(eq(egsGames.appName, entry.appName));
          let candidateId = existing?.appId;
          if (candidateId === undefined) {
            const [gameRow] = yield* tx
              .insert(games)
              .values({ appId: sql`nextval('egs_app_id_seq')`, name: title })
              .returning({ appId: games.appId });
            candidateId = gameRow!.appId;
          }
          // Конфликт — гонка двух вставок нового `appName` (обе не видят строку до
          // коммита друг друга). Строка `games` проигравшего остаётся сиротой —
          // каталог её не покажет: `egs_games` на неё не ссылается.
          const [row] = yield* tx
            .insert(egsGames)
            .values({
              appId: candidateId,
              appName: entry.appName,
              namespace: entry.namespace,
              catalogItemId: entry.catalogItemId,
              title,
              description: entry.catalog?.description ?? null,
              developer: entry.catalog?.developer ?? null,
              coverUrl: entry.catalog?.coverUrl ?? null,
              heroUrl: entry.catalog?.heroUrl ?? null,
              buildVersion: entry.buildVersion,
              thirdParty: entry.catalog?.thirdParty ?? null,
              catalogFetchedAt: entry.catalog ? now : null,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: egsGames.appName,
              set: entry.catalog
                ? {
                    namespace: entry.namespace,
                    catalogItemId: entry.catalogItemId,
                    title,
                    description: entry.catalog.description,
                    developer: entry.catalog.developer,
                    coverUrl: entry.catalog.coverUrl,
                    heroUrl: entry.catalog.heroUrl,
                    buildVersion: entry.buildVersion,
                    thirdParty: entry.catalog.thirdParty,
                    catalogFetchedAt: now,
                    updatedAt: now,
                  }
                : {
                    namespace: entry.namespace,
                    catalogItemId: entry.catalogItemId,
                    buildVersion: entry.buildVersion,
                    updatedAt: now,
                  },
            })
            .returning({ appId: egsGames.appId });
          const appId = row!.appId;
          result.set(entry.appName, appId);
          // Строка `games` здесь уже есть всегда — по сути это update имени.
          if (entry.catalog) {
            yield* tx
              .insert(games)
              .values({ appId, name: title })
              .onConflictDoUpdate({
                target: games.appId,
                set: { name: title, updatedAt: now },
              });
          }
        }
      }),
    );
    return result;
  }).pipe(Effect.orDie);

export const egsGamesByName = (
  appNames: ReadonlyArray<string>,
): Effect.Effect<
  ReadonlyArray<{
    readonly appName: string;
    readonly appId: number;
    readonly catalogFetchedAt: Date | null;
  }>,
  never,
  Db
> =>
  Effect.gen(function* () {
    if (appNames.length === 0) return [];
    const db = yield* Db;
    return yield* db
      .select({
        appName: egsGames.appName,
        appId: egsGames.appId,
        catalogFetchedAt: egsGames.catalogFetchedAt,
      })
      .from(egsGames)
      .where(inArray(egsGames.appName, [...appNames]));
  }).pipe(Effect.orDie);

export const egsGameOf = (
  appId: number,
): Effect.Effect<typeof egsGames.$inferSelect | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select()
      .from(egsGames)
      .where(eq(egsGames.appId, appId));
    return row;
  }).pipe(Effect.orDie);

/**
 * Трогает только диапазон appId EGS: библиотека общая для всех магазинов.
 * `playtimeMinutes` 0 — Epic не отдаёт время в игре через device code flow.
 *
 * `FOR UPDATE` на `epic_accounts` — тот же замок, что у отвязки: иначе
 * синхронизация, шедшая во время отвязки, вернула бы игры в библиотеку навсегда.
 * `false` — привязки нет или она уже на другой аккаунт.
 */
export const replaceUserEgsGames = (
  userId: string,
  accountId: string,
  appIds: ReadonlyArray<number>,
  now: Date,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction((tx) =>
      Effect.gen(function* () {
        const [account] = yield* tx
          .select({ accountId: epicAccounts.accountId })
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, userId))
          .for("update");
        if (account === undefined || account.accountId !== accountId)
          return false;
        if (appIds.length > 0) {
          yield* tx
            .insert(userGames)
            .values(
              appIds.map((appId) => ({
                userId,
                appId,
                playtimeMinutes: 0,
                syncedAt: now,
              })),
            )
            .onConflictDoNothing();
        }
        yield* tx
          .delete(userGames)
          .where(
            appIds.length === 0
              ? and(
                  eq(userGames.userId, userId),
                  between(userGames.appId, EGS_APP_ID_MIN, EGS_APP_ID_MAX),
                )
              : and(
                  eq(userGames.userId, userId),
                  between(userGames.appId, EGS_APP_ID_MIN, EGS_APP_ID_MAX),
                  notInArray(userGames.appId, [...appIds]),
                ),
          );
        yield* tx
          .update(epicAccounts)
          .set({ syncedAt: now, syncRequestedAt: null, syncError: null })
          .where(eq(epicAccounts.userId, userId));
        return true;
      }),
    );
  }).pipe(Effect.orDie);

/** Причина, по которой игру EGS не запустить; `null` — запускается. */
export const egsNotRunnable = (
  row: Pick<typeof egsGames.$inferSelect, "blockedReason" | "thirdParty">,
): string | null =>
  row.blockedReason ?? (row.thirdParty ? egsNotRunnableReason : null);
