// SQL поверх привязанных аккаунтов Epic и очереди отзывов refresh-токена (план «Epic Games
// Store», задача 8). Протокол Epic (HTTP, расшифровка `sealed`) сюда не попадает — это
// `EpicTokens.ts`; каталог игр и библиотека игрока (`egs_games`/`user_games`) — отдельные функции
// задачи 2 (`packages/db/src/egs.ts`), здесь не повторяются.
import { Db, epicAccounts, epicLogins, epicRevocations } from "@cg/db";
import type { EpicAccountState, EpicLoginStatus } from "@cg/rpc";
import { and, asc, eq, inArray, isNull, lte, ne, notInArray, or } from "drizzle-orm";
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
 * библиотеки просится сразу после привязки/перепривязки). Перепривязка (у
 * пользователя уже есть строка — тот же или другой аккаунт Epic): прежний
 * запечатанный refresh-токен уходит в очередь `epic_revocations` той же
 * транзакцией — как при отвязке (`EpicLoginRepo.unlink` в API), иначе он
 * остаётся действующим у Epic. Сам отзыв делает `EpicRunner` с его
 * повторами (`markRevocationRetry`): неудача отзыва привязку не валит.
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
          .select({ accountId: epicAccounts.accountId, sealed: epicAccounts.sealed })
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

/**
 * Отзывы в очереди, готовые к попытке прямо сейчас (`retryAt` не выставлен
 * или уже прошёл) — самые старые первыми. Отзыв, которому отодвинули
 * `retryAt` (`markRevocationRetry`, неудача не `invalidGrant` — Review
 * Focus 5, Fix round 1), пропускается, пока отсрочка не истечёт, но не
 * блокирует более новые отзывы без отсрочки.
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
      .where(or(isNull(epicRevocations.retryAt), lte(epicRevocations.retryAt, now)))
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
 * Отзыв не удался по причине, не связанной с тем, что токен уже мёртв у Epic
 * (сеть/5xx/429) — следующая попытка не раньше `retryAt`, чтобы не долбить
 * Epic каждый тик (Review Focus 5) и не блокировать более новые отзывы
 * (`revocations` берёт самые старые первыми без учёта отсрочки).
 */
export const markRevocationRetry = (id: string, retryAt: Date): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.update(epicRevocations).set({ retryAt }).where(eq(epicRevocations.id, id));
  }).pipe(Effect.orDie);

// --- Попытки привязки аккаунта Epic (device code flow, задача 9) ---------

/** Активные состояния попытки — те, что ведёт фоновый цикл `EpicRunner`. */
const activeLoginStates: ReadonlyArray<EpicLoginStatus> = ["pending", "waiting"];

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
          exclude.length > 0 ? notInArray(epicLogins.id, [...exclude]) : undefined,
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
  code: { readonly userCode: string; readonly verifyUrl: string; readonly expiresAt: Date },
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
): Effect.Effect<boolean, never, Db> => updateLogin(id, activeLoginStates, { state, reason });

/** Состояние попытки, которое читает опрос перед каждым запросом к Epic. */
export interface EpicLoginCheck {
  readonly state: EpicLoginStatus;
  readonly expiresAt: Date | null;
}

/** Строки нет (например, её успела удалить чистка) — `undefined`. */
export const loginState = (id: string): Effect.Effect<EpicLoginCheck | undefined, never, Db> =>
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
 * `EpicRunner` (Review Focus 1), поэтому все `waiting`-попытки прежнего
 * процесса больше никто не опрашивает — все → `failed` с `reason`.
 * `pending` не трогаем: их ещё можно начать заново без потери (код устройства
 * для них ни разу не запрашивался). Возвращает id проваленных.
 */
export const failWaitingOnStart = (reason: string): Effect.Effect<ReadonlyArray<string>, never, Db> =>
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
 * Магазин выключен: и `pending`, и `waiting` попытки → `failed` с `reason`
 * (Fix round 1 — раньше трогались только `pending`, а `waiting`-попытки,
 * у которых уже идёт свой fiber опроса, продолжали стучаться в Epic; теперь
 * их fiber'ы интерпретирует сам `EpicRunner` до вызова этой функции, здесь —
 * только финальная запись строки). Без единого запроса к Epic.
 */
export const failAllPending = (reason: string): Effect.Effect<ReadonlyArray<string>, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const rows = yield* db
      .update(epicLogins)
      .set({ state: "failed", reason })
      .where(inArray(epicLogins.state, [...activeLoginStates]))
      .returning({ id: epicLogins.id });
    return rows.map((row) => row.id);
  }).pipe(Effect.orDie);
