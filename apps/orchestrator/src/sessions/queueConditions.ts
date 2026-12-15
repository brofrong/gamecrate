// Условия очереди сессий — общие для планировщика, снимка очереди и
// автомасштабирования облака, чтобы все они видели одну и ту же очередь.
import { installJobs, ownGames, sessions, user } from "@cg/db";
import { and, asc, desc, eq, isNull, type SQL, sql } from "drizzle-orm";

/**
 * Период планировщика. Лежит рядом с условиями очереди: по нему облако
 * судит, давно ли сессия ждёт места.
 */
export const SCHEDULER_INTERVAL = "2 seconds";

/**
 * Строка в каталоге своих игр (сборки вне Steam) — независимо от `published`. Такая сессия
 * никогда не уходит в установку: пакет раскатывается на воркеры заранее.
 */
const ownGameRow: SQL = sql`exists (select 1 from ${ownGames} where ${ownGames.appId} = ${sessions.appId})`;

/**
 * Пользователь сессии — админ. Роль читается на момент размещения: снятая роль оставляет
 * его сессию на неопубликованную игру ждать в очереди.
 */
export const ownerAdmin: SQL<boolean> = sql<boolean>`exists (select 1 from ${user} where ${user.id} = ${sessions.userId} and ${user.role} = 'admin')`;

/**
 * Своя игра сессии с готовой версией и не удаляется; открыта игрокам (`published`)
 * или сессия админа, который проверяет сборку до публикации.
 */
const ownGameLaunchable: SQL = sql`exists (select 1 from ${ownGames} where ${ownGames.appId} = ${sessions.appId} and ${ownGames.version} is not null and ${ownGames.deletingAt} is null and (${ownGames.published} or ${ownerAdmin}))`;

/**
 * Игру сессии можно запустить: Steam-игра или своя игра по `ownGameLaunchable`
 * (`placeOne` просматривает только такие сессии).
 */
export const placeableGame: SQL = sql`(${ownGameLaunchable} or not ${ownGameRow})`;

/**
 * У пользователя сессии нет активной (`queued`/`running`) задачи установки,
 * которую качают его Steam-профилем. Иначе сессия ждёт в очереди её конца:
 * профиль пользователя в каждый момент держит ровно один процесс,
 * иначе выгрузка установщика сделала бы выгрузку сессии устаревшей.
 */
export const ownerFree: SQL = sql`not exists (select 1 from ${installJobs} where ${installJobs.userId} = ${sessions.userId} and ${installJobs.state} in ('queued', 'running'))`;

/**
 * Пользователь сессии заблокирован админом (`user.blocked_at`). api проверяет
 * это при создании сессии, но админ мог заблокировать уже после — такую сессию
 * не размещаем и не ставим в установку, а валим (`blockedFailure`).
 */
export const userBlocked: SQL<boolean> = sql<boolean>`exists (select 1 from ${user} where ${user.id} = ${sessions.userId} and ${user.blockedAt} is not null)`;

export const waitingInQueue: SQL = and(
  eq(sessions.state, "queued"),
  isNull(sessions.stopRequestedAt),
  ownerFree,
)!;

/**
 * Порядок размещения: приоритет тарифа по убыванию,
 * затем время входа в очередь (`created_at`; после установки сессия его
 * сохраняет и не уходит в хвост), при равенстве — `id` (как `scheduler/QueueSnapshot.rankQueue`).
 */
export const queueOrder = [
  desc(sessions.queuePriority),
  asc(sessions.createdAt),
  asc(sessions.id),
] as const;
