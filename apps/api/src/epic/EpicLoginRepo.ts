// Запросы для привязки аккаунта Epic Games игроком (`epic.*`, план «Epic
// Games Store», задача 12): попытка привязки (`epic_logins`, по образцу
// `SteamLoginRepo`), текущий привязанный аккаунт и отвязка (`epic_accounts`
// → `epic_revocations`, одной транзакцией), запрос ручной синхронизации
// библиотеки кнопкой «Обновить» (`epic.refresh`).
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

/** Активные (незавершённые) состояния попытки — как у Steam (`SteamLoginRepo.activeStates`). */
const activeStates: ReadonlyArray<EpicLoginState> = ["pending", "waiting"];

/** Не просить синхронизацию библиотеки заново чаще, чем раз в этот срок (кнопка «Обновить»). */
const REFRESH_COOLDOWN = Duration.seconds(60);

/**
 * Попытка висит в `pending` дольше этого — оркестратор не ответил кодом
 * устройства (как `PENDING_LIMIT` в `steamLogin/rpc.ts`, только здесь —
 * условие прямого `UPDATE` в `latest`, а не только на отображении, см. M1,
 * «fix round 1»).
 */
const PENDING_LIMIT = Duration.seconds(60);

/** Строка попытки привязки, достаточная для построения `EpicLoginView` (`epic/rpc.ts`). */
export interface EpicLoginRow {
  readonly id: string;
  readonly state: EpicLoginState;
  readonly userCode: string | null;
  readonly verifyUrl: string | null;
  readonly reason: string | null;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
}

/** Привязанный аккаунт Epic, достаточный для `EpicAccountView`/`EpicStatus` (`epic/rpc.ts`). */
export interface EpicAccountRow {
  readonly displayName: string;
  readonly state: EpicAccountState;
  readonly syncedAt: Date | null;
  readonly syncRequestedAt: Date | null;
}

/**
 * Заводит новую попытку привязки: под `pg_advisory_xact_lock(hashtext(userId))`
 * отменяет активные (`pending`/`waiting`) попытки пользователя и вставляет
 * новую `pending` — одной транзакцией, по образцу `SteamLoginRepo.start`
 * (тот же приём с advisory-локом против гонки уникального индекса при READ
 * COMMITTED, здесь индекса нет, но лок всё равно гарантирует «не больше
 * одной активной попытки» без проверки-потом-вставки).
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
 * Последняя по времени попытка привязки пользователя, `undefined` — попыток
 * не было вовсе. Протухший `pending` (старше `PENDING_LIMIT` — оркестратор
 * не ответил кодом устройства) сначала переводится в `failed` с
 * `epicLoginRetryReason` прямо в БД условным `UPDATE … WHERE state =
 * 'pending' AND created_at < …` (M1, «fix round 1»; раньше это делалось
 * только на отображении в `epic/rpc.ts`, не в самой строке). Условие на
 * `state = 'pending'` то же, что у оркестраторского `setWaitingLogin`
 * (`EpicRepo.ts`, двигает строку только из `pending`) — если он успел
 * первым выдать код, наш `UPDATE` просто не находит строк и гонка
 * закрывается без конфликта.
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

/** Отменяет активную попытку пользователя, если она есть (не ошибка, если её уже нет). */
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

/** Привязанный аккаунт Epic пользователя, `undefined` — не привязан. */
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
 * Отвязывает аккаунт Epic пользователя — одной транзакцией: под тем же
 * advisory-локом (`hashtext(userId)`), что и `start` (M2/M3, «fix round 1»
 * — отвязка и начало новой попытки привязки того же пользователя теперь
 * серилизуются между собой), строка `epic_accounts` берётся `FOR UPDATE`,
 * активная попытка привязки (`pending`/`waiting`) отменяется (иначе
 * оркестратор мог бы довести до конца старую попытку уже после того, как
 * игрок отвязал аккаунт), затем — строка в `epic_revocations` с
 * запечатанным (`sealed`) refresh-токеном (его фактический отзыв у Epic
 * сделает фоновый цикл оркестратора, задача 9), удаление `epic_accounts`,
 * удаление EGS-строк (`appId` в диапазоне EGS) `userGames` этого
 * пользователя — Steam-строки и свои игры не трогает. Аккаунта не было —
 * активная попытка всё равно отменяется, остальное — не ошибка, просто
 * ничего не делает (как у игрока, так и в `admin.users.resetEpic`).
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
        yield* tx.delete(userGames).where(
          and(
            eq(userGames.userId, userId),
            between(userGames.appId, EGS_APP_ID_MIN, EGS_APP_ID_MAX),
          ),
        );
      }),
    );
  }).pipe(Effect.orDie);

/**
 * Просит синхронизацию библиотеки Epic прямо сейчас (кнопка «Обновить»,
 * `epic.refresh`): ставит `syncRequestedAt = now`, если аккаунт в состоянии
 * `ok` (M5, «fix round 1» — `relink`-аккаунт просить синхронизацию не может,
 * его refresh-токен уже протух/отозван, синхронизировать нечем), запрос ещё
 * не стоит и библиотека не обновлялась в последние `REFRESH_COOLDOWN`
 * (защита от повторных кликов — фоновый цикл снимет запрос сам, когда
 * синхронизация пройдёт). Аккаунта нет вовсе или он не в состоянии `ok` —
 * вызывающий (`epic/rpc.ts`) отдельно возвращает `EpicNotLinked` до вызова
 * этой функции; здесь условие `state = 'ok'` — вторая, независимая от
 * вызывающего код гарантия (защита от будущих мест вызова, не только текущего).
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
