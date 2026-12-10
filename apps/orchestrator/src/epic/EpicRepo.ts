// SQL поверх привязанных аккаунтов Epic, попыток привязки и очереди отзывов refresh-токена.
// Протокол Epic (HTTP, расшифровка `sealed`) — в `EpicTokens.ts`; каталог и библиотека игрока
// (`egs_games`/`user_games`) — в `packages/db/src/egs.ts`.
import { Db, epicAccounts, epicLogins, epicRevocations } from "@cg/db";
import type { EpicAccountState, EpicLoginStatus } from "@cg/rpc";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  notInArray,
  or,
} from "drizzle-orm";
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
 * Аккаунт уже привязан к другому пользователю — `taken`. Гонку двух одновременных привязок
 * одного `accountId` решает уникальный индекс `epic_accounts_account_id_unique`: проигравший
 * падает дефектом, повторный запрос вернёт `taken`. `syncRequestedAt=now` — синхронизация
 * сразу после привязки. При перепривязке прежний запечатанный refresh-токен уходит в
 * `epic_revocations` той же транзакцией (как при отвязке, `EpicLoginRepo.unlink` в API), иначе
 * он остаётся действующим у Epic; неудача самого отзыва привязку не валит.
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
        const [previous] = yield* db
          .select({
            accountId: epicAccounts.accountId,
            sealed: epicAccounts.sealed,
          })
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, userId))
          .for("update");
        if (previous !== undefined)
          yield* db.insert(epicRevocations).values({
            userId,
            accountId: previous.accountId,
            sealed: previous.sealed,
          });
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
 * Ротация refresh-токена. Фильтр и по `accountId`: пользователь мог за это время перепривязать
 * другой аккаунт, и запись не должна задеть новую строку — ноль затронутых строк тогда ожидаем.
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
      .where(
        and(
          eq(epicAccounts.userId, userId),
          eq(epicAccounts.accountId, accountId),
        ),
      );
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

/**
 * `syncRequestedAt=retryAt`: своей колонки отсрочки у `epic_accounts` нет, повтор переиспользует
 * момент, который читает `syncQueue`.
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
 * Запрошенные синхронизации, самые старые первыми; только `state='ok'` — `relink` ждёт новой
 * привязки игроком, фоновый цикл его не трогает.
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
      .where(
        and(
          eq(epicAccounts.state, "ok"),
          lte(epicAccounts.syncRequestedAt, now),
        ),
      )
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

/**
 * Отзывы, готовые к попытке (`retryAt` не выставлен или прошёл), самые старые первыми.
 * Отложенный отзыв пропускается и не блокирует более новые.
 */
export const revocations = (
  limit: number,
  now: Date,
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
      .where(
        or(isNull(epicRevocations.retryAt), lte(epicRevocations.retryAt, now)),
      )
      .orderBy(asc(epicRevocations.createdAt))
      .limit(limit);
  }).pipe(Effect.orDie);

/** Отзыв обработан (Epic подтвердил или токен уже был мёртв) — убрать из очереди. */
export const deleteRevocation = (id: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.delete(epicRevocations).where(eq(epicRevocations.id, id));
  }).pipe(Effect.orDie);

/**
 * Отзыв не удался не из-за мёртвого токена (сеть/5xx/429) — следующая попытка не раньше
 * `retryAt`, чтобы не долбить Epic каждый тик и не блокировать более новые отзывы.
 */
export const markRevocationRetry = (
  id: string,
  retryAt: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicRevocations)
      .set({ retryAt })
      .where(eq(epicRevocations.id, id));
  }).pipe(Effect.orDie);

// --- Попытки привязки аккаунта Epic (device code flow) ---------

/** Активные состояния попытки — те, что ведёт фоновый цикл `EpicRunner`. */
const activeLoginStates: ReadonlyArray<EpicLoginStatus> = [
  "pending",
  "waiting",
];

/** Попытка, которую раннеру предстоит начать (код устройства ещё не запрошен). */
export interface PendingEpicLogin {
  readonly id: string;
  readonly userId: string;
}

/**
 * Самые старые `pending`-попытки, не больше `limit`, кроме уже взятых этим
 * процессом (`exclude` — они остаются `pending`, пока Epic не выдал код). Как
 * `SteamLoginRepo.pending`.
 */
export const pendingLogins = (
  limit: number,
  exclude: ReadonlyArray<string> = [],
): Effect.Effect<ReadonlyArray<PendingEpicLogin>, never, Db> =>
  Effect.gen(function* () {
    if (limit <= 0) return [];
    const db = yield* Db;
    return yield* db
      .select({ id: epicLogins.id, userId: epicLogins.userId })
      .from(epicLogins)
      .where(
        and(
          eq(epicLogins.state, "pending"),
          exclude.length > 0
            ? notInArray(epicLogins.id, [...exclude])
            : undefined,
        ),
      )
      .orderBy(asc(epicLogins.createdAt))
      .limit(limit);
  }).pipe(Effect.orDie);

/** Условное обновление попытки: `true`, если строка была в одном из `from` и обновлена. */
const updateLogin = (
  id: string,
  from: ReadonlyArray<EpicLoginStatus>,
  values: Partial<typeof epicLogins.$inferInsert>,
): Effect.Effect<boolean, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(epicLogins)
      .set(values)
      .where(and(eq(epicLogins.id, id), inArray(epicLogins.state, [...from])))
      .returning({ id: epicLogins.id });
    return rows.length > 0;
  }).pipe(Effect.orDie);

/** Epic выдал код устройства: `pending → waiting`. `false` — попытку уже отменили/удалили. */
export const setWaitingLogin = (
  id: string,
  code: {
    readonly userCode: string;
    readonly verifyUrl: string;
    readonly expiresAt: Date;
  },
): Effect.Effect<boolean, never, Db> =>
  updateLogin(id, ["pending"], {
    state: "waiting",
    userCode: code.userCode,
    verifyUrl: code.verifyUrl,
    expiresAt: code.expiresAt,
  });

/** Итог попытки; `reason` — текст для игрока (`@cg/rpc`) или `null` (`done`/`expired`). */
export const finishLogin = (
  id: string,
  state: "done" | "expired" | "failed",
  reason: string | null,
): Effect.Effect<boolean, never, Db> =>
  updateLogin(id, activeLoginStates, { state, reason });

/** Состояние попытки, которое читает опрос перед каждым запросом к Epic. */
export interface EpicLoginCheck {
  readonly state: EpicLoginStatus;
  readonly expiresAt: Date | null;
}

/** Строки нет (например, её успела удалить чистка) — `undefined`. */
export const loginState = (
  id: string,
): Effect.Effect<EpicLoginCheck | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({ state: epicLogins.state, expiresAt: epicLogins.expiresAt })
      .from(epicLogins)
      .where(eq(epicLogins.id, id));
    return row as EpicLoginCheck | undefined;
  }).pipe(Effect.orDie);

/**
 * При старте оркестратора: `device_code` живёт только в памяти процесса
 * `EpicRunner`, поэтому `waiting`-попытки прежнего процесса никто не опрашивает → `failed`.
 * `pending` не трогаем: их ещё можно начать заново без потери (код устройства
 * для них ни разу не запрашивался). Возвращает id проваленных.
 */
export const failWaitingOnStart = (
  reason: string,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(epicLogins)
      .set({ state: "failed", reason })
      .where(eq(epicLogins.state, "waiting"))
      .returning({ id: epicLogins.id });
    return rows.map((row) => row.id);
  }).pipe(Effect.orDie);

/**
 * Магазин выключен: и `pending`, и `waiting` попытки → `failed` с `reason`, без запросов к Epic.
 * Fiber'ы опроса `waiting`-попыток `EpicRunner` прерывает до вызова — здесь только запись строк.
 */
export const failAllPending = (
  reason: string,
): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(epicLogins)
      .set({ state: "failed", reason })
      .where(inArray(epicLogins.state, [...activeLoginStates]))
      .returning({ id: epicLogins.id });
    return rows.map((row) => row.id);
  }).pipe(Effect.orDie);
