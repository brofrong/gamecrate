// Каталог Epic Games Store и библиотека игроков (план «Epic Games Store»,
// 2026-12-07, задача 2): выдача appId новым играм EGS, настройки магазина
// (по образцу `loadCloudSettings`/`saveCloudSettings`, `cloud.ts:195,218`) и
// замена EGS-части библиотеки пользователя при синхронизации (Task 3).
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

/**
 * Каталожные поля игры EGS (экран каталога): отсутствуют у записей, для
 * которых известен только манифест сборки (новая игра, карточку каталога
 * ещё не брали) — тогда `upsertEgsGames` их не трогает.
 */
export type EgsCatalogFields = {
  readonly title: string;
  readonly description: string | null;
  readonly developer: string | null;
  readonly coverUrl: string | null;
  readonly heroUrl: string | null;
  readonly thirdParty: string | null;
};

/**
 * Новая версия сборки игры EGS (манифест `Live`) и, если он был взят вместе с
 * ней, слепок карточки каталога. `appName` — человекочитаемый ID Epic, ключ
 * строки `egs_games` (конфликт upsert'а по нему).
 */
export type EgsGameUpsert = {
  readonly appName: string;
  readonly namespace: string;
  readonly catalogItemId: string;
  readonly buildVersion: string;
  readonly catalog?: EgsCatalogFields;
};

const decodeEgsSettings = Schema.decodeUnknownEffect(EgsSettings);

/** Значения по умолчанию — когда записи `"egs"` в `settings` ещё нет. */
const defaultEgsSettings: EgsSettings = withEgsSettingsDefaults(null);

/**
 * Настройки Epic Games Store. Записи нет — значения по умолчанию;
 * недостающие поля (запись прежней версии) — дополняются значениями по
 * умолчанию; запись не проходит схему — тоже по умолчанию, с предупреждением
 * в логе. Ошибки БД — дефекты. По образцу `loadCloudSettings`.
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

/** Сохраняет настройки Epic Games Store (значение уже проверено схемой RPC) и возвращает их. */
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
 * Заводит новые игры EGS и обновляет известные, по `appName` (ключ каталога
 * Epic). Новый `appName` берёт следующий `appId` из `egs_app_id_seq`
 * (диапазон `EGS_APP_ID_MIN..MAX`) и строку `games` (`name` = заголовок
 * каталога, если он известен, иначе сам `appName`). `catalog` не передан —
 * каталожные поля и `catalogFetchedAt` не трогаются (манифест сборки обновил
 * только версию), `buildVersion`/`namespace`/`catalogItemId` обновляются
 * всегда; `catalog` передан — обновляются и они, и `games.name`. Конфликт по
 * `app_name` разрешается `on conflict … do update … returning app_id`: гонка
 * двух одновременных upsert'ов одного `appName` — одна строка, обе выдачи
 * получают один и тот же `appId` (проигравший тратит впустую одно значение
 * последовательности — это ожидаемо, появление дырок в appId не проблема).
 * Возвращает карту `appName → appId` всех переданных записей.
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
          // Строка `egs_games.app_id` ссылается на `games.app_id` — строка
          // `games` должна существовать уже к моменту вставки `egs_games`
          // (FK проверяется немедленно, не отложенно). Для уже известного
          // `appName` строка `games` точно есть — берём её `appId`; для
          // нового заводим её здесь же, новым значением `nextval`.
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
          // Конфликт по `app_name` — две одновременные вставки одного нового
          // `appName` (гонка не ловится проверкой выше: обе видят «строки
          // нет» до коммита друг друга). Проигравшая сторона уже завела
          // свою строку `games` с `candidateId` впустую (как и значение
          // последовательности) — это допустимо, страница каталога её не
          // покажет, потому что `egs_games` на неё не ссылается.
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
          // `catalog` есть — обновляем и имя в `games` (строка уже есть в
          // обоих случаях — новом и известном `appName` — вставка только
          // заводит её при столкновении с чужим `appId`, чего здесь быть не
          // может: `appId` найден выше или только что создан этой же
          // транзакцией).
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

/** Строка каталога EGS по списку `appName` (для сверки результата установки с заявкой). */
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

/** Строка каталога EGS по `appId` (страница игры, проверка запуска); нет строки — `undefined`. */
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
 * Заменяет EGS-часть библиотеки пользователя после синхронизации с Epic:
 * вставляет недостающие `userGames` из `appIds` (`playtimeMinutes` 0 — Epic
 * не отдаёт время в игре через device code flow), удаляет строки
 * пользователя с `appId` в диапазоне EGS, которых больше нет в `appIds`, и
 * отмечает успех синхронизации в `epic_accounts` (`syncedAt = now`, запрос и
 * ошибка сброшены). Строки вне диапазона EGS (игры Steam, свои игры) не
 * трогает — та же библиотека хранит все магазины вместе. Одной транзакцией,
 * как `replaceLibrary` (`LibraryRepo.ts`), но без `games`/`syncedAt`-сравнения:
 * каталог обновляет `upsertEgsGames`, тут только список владения.
 *
 * Пишет, только если привязка ещё та же: строка `epic_accounts` пользователя
 * есть и её `accountId` — тот, с которым синхронизация начиналась. Строка
 * берётся `FOR UPDATE` — тот же замок, что у отвязки (`EpicLoginRepo.unlink`,
 * и админский сброс через неё): отвязка, закоммиченная раньше, — строки нет,
 * ничего не пишем; начатая позже — ждёт нашего коммита и удаляет EGS-строки
 * уже после нас. Иначе синхронизация, шедшая во время отвязки, вернула бы
 * игры в библиотеку навсегда (повторной у отвязанного аккаунта не будет).
 * `true` — записали, `false` — привязки нет или она уже другая.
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
        yield* tx.delete(userGames).where(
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

/**
 * Игру EGS не запустить в GameCrate: пометка админа (`blockedReason`), если
 * её нет — сторонний лаунчер (`thirdParty` из каталога Epic,
 * `egsNotRunnableReason`), иначе `null` — запускается как обычно.
 */
export const egsNotRunnable = (
  row: Pick<typeof egsGames.$inferSelect, "blockedReason" | "thirdParty">,
): string | null => row.blockedReason ?? (row.thirdParty ? egsNotRunnableReason : null);
