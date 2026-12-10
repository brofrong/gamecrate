// Привязку Epic по коду устройства проводит оркестратор; api заводит попытку
// (`epic_logins`), отвязывает аккаунт и просит синхронизацию библиотеки.
import {
  Db,
  type EpicAccountState,
  type EpicLoginState,
  epicAccounts,
  epicLogins,
  epicRevocations,
  userGames,
} from "@cg/db";
import { EGS_APP_ID_MAX, EGS_APP_ID_MIN, epicLoginRetryReason } from "@cg/rpc";
import { and, between, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { Duration, Effect } from "effect";

const activeStates: ReadonlyArray<EpicLoginState> = ["pending", "waiting"];

/** Защита кнопки «Обновить» от повторных кликов. */
const REFRESH_COOLDOWN = Duration.seconds(60);

/**
 * `pending` дольше этого — оркестратор не ответил кодом устройства. В отличие
 * от Steam, `latest` переводит такую строку в `failed` прямо в БД.
 */
const PENDING_LIMIT = Duration.seconds(60);

export interface EpicLoginRow {
  readonly id: string;
  readonly state: EpicLoginState;
  readonly userCode: string | null;
  readonly verifyUrl: string | null;
  readonly reason: string | null;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
}

export interface EpicAccountRow {
  readonly displayName: string;
  readonly state: EpicAccountState;
  readonly syncedAt: Date | null;
  readonly syncRequestedAt: Date | null;
}

/**
 * Уникального индекса на активную попытку здесь нет — «не больше одной
 * активной» держит только advisory-лок (как в `SteamLoginRepo.start`).
 */
export const start = (userId: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId})::bigint)`,
        );
        yield* tx
          .update(epicLogins)
          .set({ state: "cancelled" })
          .where(
            and(
              eq(epicLogins.userId, userId),
              inArray(epicLogins.state, activeStates),
            ),
          );
        yield* tx.insert(epicLogins).values({ userId, state: "pending" });
      }),
    );
  }).pipe(Effect.orDie);

/**
 * `undefined` — попыток не было. Оркестраторский `setWaitingLogin`
 * (`EpicRepo.ts`) тоже двигает строку только из `pending`: если он успел
 * выдать код первым, наш `UPDATE` не находит строк — гонка без конфликта.
 */
export const latest = (
  userId: string,
  now: Date,
): Effect.Effect<EpicLoginRow | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicLogins)
      .set({ state: "failed", reason: epicLoginRetryReason })
      .where(
        and(
          eq(epicLogins.userId, userId),
          eq(epicLogins.state, "pending"),
          lt(
            epicLogins.createdAt,
            new Date(now.getTime() - Duration.toMillis(PENDING_LIMIT)),
          ),
        ),
      );
    const [row] = yield* db
      .select({
        id: epicLogins.id,
        state: epicLogins.state,
        userCode: epicLogins.userCode,
        verifyUrl: epicLogins.verifyUrl,
        reason: epicLogins.reason,
        expiresAt: epicLogins.expiresAt,
        createdAt: epicLogins.createdAt,
      })
      .from(epicLogins)
      .where(eq(epicLogins.userId, userId))
      .orderBy(sql`${epicLogins.createdAt} desc`)
      .limit(1);
    return row;
  }).pipe(Effect.orDie);

export const cancel = (userId: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicLogins)
      .set({ state: "cancelled" })
      .where(
        and(
          eq(epicLogins.userId, userId),
          inArray(epicLogins.state, activeStates),
        ),
      );
  }).pipe(Effect.orDie);

/** `undefined` — не привязан. */
export const account = (
  userId: string,
): Effect.Effect<EpicAccountRow | undefined, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const [row] = yield* db
      .select({
        displayName: epicAccounts.displayName,
        state: epicAccounts.state,
        syncedAt: epicAccounts.syncedAt,
        syncRequestedAt: epicAccounts.syncRequestedAt,
      })
      .from(epicAccounts)
      .where(eq(epicAccounts.userId, userId));
    return row;
  }).pipe(Effect.orDie);

/**
 * Тот же advisory-лок, что у `start`: отвязка и новая привязка того же
 * пользователя сериализуются. Активную попытку отменяем, иначе оркестратор
 * доведёт её уже после отвязки. Refresh-токен у Epic отзывает фоновый цикл
 * оркестратора по строке `epic_revocations`. Аккаунта нет — не ошибка
 * (вызывается и из `admin.users.resetEpic`).
 */
export const unlink = (userId: string): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db.transaction((tx) =>
      Effect.gen(function* () {
        yield* tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${userId})::bigint)`,
        );
        const [existing] = yield* tx
          .select({
            accountId: epicAccounts.accountId,
            sealed: epicAccounts.sealed,
          })
          .from(epicAccounts)
          .where(eq(epicAccounts.userId, userId))
          .for("update");
        yield* tx
          .update(epicLogins)
          .set({ state: "cancelled" })
          .where(
            and(
              eq(epicLogins.userId, userId),
              inArray(epicLogins.state, activeStates),
            ),
          );
        if (existing === undefined) return;
        yield* tx.insert(epicRevocations).values({
          userId,
          accountId: existing.accountId,
          sealed: existing.sealed,
        });
        yield* tx.delete(epicAccounts).where(eq(epicAccounts.userId, userId));
        yield* tx
          .delete(userGames)
          .where(
            and(
              eq(userGames.userId, userId),
              between(userGames.appId, EGS_APP_ID_MIN, EGS_APP_ID_MAX),
            ),
          );
      }),
    );
  }).pipe(Effect.orDie);

/**
 * У `relink`-аккаунта refresh-токен протух или отозван — синхронизировать
 * нечем. `epic/rpc.ts` уже отвечает `EpicNotLinked` до вызова; `state = 'ok'`
 * здесь — независимая гарантия для будущих мест вызова. Запрос снимает
 * фоновый цикл оркестратора после синхронизации.
 */
export const requestRefresh = (
  userId: string,
  now: Date,
): Effect.Effect<void, never, Db> =>
  Effect.gen(function* () {
    const db = yield* Db;
    yield* db
      .update(epicAccounts)
      .set({ syncRequestedAt: now })
      .where(
        and(
          eq(epicAccounts.userId, userId),
          eq(epicAccounts.state, "ok"),
          isNull(epicAccounts.syncRequestedAt),
          or(
            isNull(epicAccounts.syncedAt),
            lt(
              epicAccounts.syncedAt,
              new Date(now.getTime() - Duration.toMillis(REFRESH_COOLDOWN)),
            ),
          ),
        ),
      );
  }).pipe(Effect.orDie);
