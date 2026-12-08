// SQL поверх привязанных аккаунтов Epic и очереди отзывов refresh-токена (план «Epic Games
// Store», задача 8). Протокол Epic (HTTP, расшифровка `sealed`) сюда не попадает — это
// `EpicTokens.ts`; каталог игр и библиотека игрока (`egs_games`/`user_games`) — отдельные функции
// задачи 2 (`packages/db/src/egs.ts`), здесь не повторяются.
import { Db, epicAccounts, epicRevocations } from "@cg/db";
import type { EpicAccountState } from "@cg/rpc";
import { and, asc, eq, lte, ne } from "drizzle-orm";
import { Effect } from "effect";

/** Привязанный аккаунт Epic — ровно то, что нужно `EpicTokens`/`EpicLibrary`. */
export interface EpicAccountRow {
  readonly userId: string;
  readonly accountId: string;
  readonly displayName: string;
  readonly sealed: string;
  readonly refreshExpiresAt: Date;
  readonly state: EpicAccountState;
}

/** Привязанный аккаунт пользователя; нет строки — `undefined`. */
export const accountOf = (
  userId: string,
): Effect.Effect<EpicAccountRow | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        userId: epicAccounts.userId,
        accountId: epicAccounts.accountId,
        displayName: epicAccounts.displayName,
        sealed: epicAccounts.sealed,
        refreshExpiresAt: epicAccounts.refreshExpiresAt,
        state: epicAccounts.state,
      })
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    return row as EpicAccountRow | undefined;
  }).pipe(Effect.orDie);

export interface LinkAccountInput {
  readonly accountId: string;
  readonly displayName: string;
  readonly sealed: string;
  readonly refreshExpiresAt: Date;
}

/**
 * Привязать аккаунт Epic к пользователю: аккаунт уже привязан к другому
 * пользователю — `taken` (проверка внутри транзакции, как `linkSteam` в
 * `SteamLoginRepo.ts`; гонка двух одновременных привязок одного `accountId`
 * двумя разными пользователями решается уникальным индексом
 * `epic_accounts_account_id_unique` — проигравшая сторона падает дефектом,
 * повторный запрос увидит уже привязанную строку и вернёт `taken`). Иначе —
 * upsert строки: `state='ok'`, `syncRequestedAt=now` (синхронизация
 * библиотеки просится сразу после привязки/перепривязки).
 */
export const linkAccount = (
  userId: string,
  tokens: LinkAccountInput,
  now: Date,
): Effect.Effect<"linked" | "taken", never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    return yield* db.transaction(() =>
      Effect.gen(function* () {
        const [owner] = yield* db
          .select({ userId: epicAccounts.userId })
          .from(epicAccounts)
          .where(
            and(
              eq(epicAccounts.accountId, tokens.accountId),
              ne(epicAccounts.userId, userId),
            ),
          );
        if (owner !== undefined) return "taken" as const;
        yield* db
          .insert(epicAccounts)
          .values({
            userId,
            accountId: tokens.accountId,
            displayName: tokens.displayName,
            sealed: tokens.sealed,
            refreshExpiresAt: tokens.refreshExpiresAt,
            state: "ok",
            syncedAt: null,
            syncRequestedAt: now,
            syncError: null,
          })
          .onConflictDoUpdate({
            target: epicAccounts.userId,
            set: {
              accountId: tokens.accountId,
              displayName: tokens.displayName,
              sealed: tokens.sealed,
              refreshExpiresAt: tokens.refreshExpiresAt,
              state: "ok",
              syncRequestedAt: now,
              syncError: null,
            },
          });
        return "linked" as const;
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Переписывает запечатанный refresh-токен после его обновления у Epic
 * (ротация). Фильтр по `accountId`, а не только по `userId` — если между
 * чтением строки и этим вызовом пользователь уже отвязал аккаунт и привязал
 * другой (новый `accountId`), обновление не должно задеть чужую (новую)
 * строку: нулевое число затронутых строк в этом случае — ожидаемо, кэш
 * вызывающей стороны всё равно будет отброшен при следующем обращении к
 * `accountOf`.
 */
export const saveSealed = (
  userId: string,
  accountId: string,
  sealed: string,
  refreshExpiresAt: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set({ sealed, refreshExpiresAt })
      .where(and(eq(epicAccounts.userId, userId), eq(epicAccounts.accountId, accountId)));
  }).pipe(Effect.orDie);

/** Refresh-токен протух/отозван Epic (`invalid_grant`) — нужна новая привязка. */
export const markRelink = (userId: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set({ state: "relink" })
      .where(eq(epicAccounts.userId, userId));
  }).pipe(Effect.orDie);

/** Синхронизация библиотеки прошла успешно: снимает запрос, чистит прежнюю ошибку. */
export const markSynced = (
  userId: string,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set({ syncedAt: now, syncRequestedAt: null, syncError: null })
      .where(eq(epicAccounts.userId, userId));
  }).pipe(Effect.orDie);

/**
 * Синхронизация не удалась: причина в `syncError` (для админки/диагностики),
 * `syncRequestedAt=retryAt` — своей колонки отсрочки у `epic_accounts` нет,
 * повторная попытка переиспользует тот же момент, который читает
 * `syncQueue`.
 */
export const markSyncFailed = (
  userId: string,
  error: string,
  retryAt: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set({ syncError: error, syncRequestedAt: retryAt })
      .where(eq(epicAccounts.userId, userId));
  }).pipe(Effect.orDie);

/**
 * Пользователи, у которых запрошена (и не отложена дальше `now`)
 * синхронизация библиотеки и аккаунт в порядке (`state='ok'` — `relink`
 * ждёт новой привязки игроком, фоновый цикл его не трогает). Самые старые
 * запросы — первыми.
 */
export const syncQueue = (
  limit: number,
  now: Date,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    if (limit <= 0) return [];
    const db = yield* Db;
    const rows = yield* db
      .select({ userId: epicAccounts.userId })
      .from(epicAccounts)
      .where(and(eq(epicAccounts.state, "ok"), lte(epicAccounts.syncRequestedAt, now)))
      .orderBy(asc(epicAccounts.syncRequestedAt))
      .limit(limit);
    return rows.map((row) => row.userId);
  }).pipe(Effect.orDie);

/** Отзыв refresh-токена, ожидающий отправки Epic (отвязка/сброс/перепривязка). */
export interface EpicRevocationRow {
  readonly id: string;
  readonly userId: string;
  readonly accountId: string;
  readonly sealed: string;
}

/** Отзывы в очереди — самые старые первыми (фоновый цикл `EpicRunner`, задача 9). */
export const revocations = (
  limit: number,
): Effect.Effect<ReadonlyArray<EpicRevocationRow>, never, Db> =>
  Effect.gen(function* () {
    if (limit <= 0) return [];
    const db = yield* Db;
    return yield* db
      .select({
        id: epicRevocations.id,
        userId: epicRevocations.userId,
        accountId: epicRevocations.accountId,
        sealed: epicRevocations.sealed,
      })
      .from(epicRevocations)
      .orderBy(asc(epicRevocations.createdAt))
      .limit(limit);
  }).pipe(Effect.orDie);

/** Отзыв обработан (Epic подтвердил или токен уже был мёртв) — убрать из очереди. */
export const deleteRevocation = (id: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.delete(epicRevocations).where(eq(epicRevocations.id, id));
  }).pipe(Effect.orDie);
