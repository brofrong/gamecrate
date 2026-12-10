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
 * У игры сессии есть строка каталога своих игр (спека 2026-11-03 «Свои игры»):
 * это своя игра (фанатский ПК-порт вне Steam), а не Steam-приложение, —
 * независимо от `published`. Такая сессия никогда не уходит в установку
 * (`placeOne`): пакет раскатывается на воркеры заранее, а не задачей
 * установки; непубликованную `placeOne` даже не просматривает.
 */
const ownGameRow: SQL = sql`exists (select 1 from ${ownGames} where ${ownGames.appId} = ${sessions.appId})`;

/** Строка каталога своей игры сессии есть и открыта игрокам (`published`). */
const ownGamePublished: SQL = sql`exists (select 1 from ${ownGames} where ${ownGames.appId} = ${sessions.appId} and ${ownGames.published})`;

/**
 * Игру сессии можно запустить: Steam-игра или открытая игрокам своя игра
 * (`placeOne` просматривает только такие сессии).
 */
export const placeableGame: SQL = sql`(${ownGamePublished} or not ${ownGameRow})`;

/**
 * У пользователя сессии нет активной (`queued`/`running`) задачи установки,
 * которую качают его Steam-профилем. Иначе сессия ждёт в очереди её конца:
 * профиль пользователя в каждый момент держит ровно один процесс (спека §6),
 * иначе выгрузка установщика сделала бы выгрузку сессии устаревшей.
 */
export const ownerFree: SQL = sql`not exists (select 1 from ${installJobs} where ${installJobs.userId} = ${sessions.userId} and ${installJobs.state} in ('queued', 'running'))`;

/**
 * Пользователь сессии заблокирован админом (`user.blocked_at`). api проверяет
 * это при создании сессии, но админ мог заблокировать уже после — такую сессию
 * не размещаем и не ставим в установку, а валим (`blockedFailure`).
 */
export const userBlocked: SQL<boolean> = sql<boolean>`exists (select 1 from ${user} where ${user.id} = ${sessions.userId} and ${user.blockedAt} is not null)`;

/**
 * Сессия ждёт в очереди: `queued` без запроса остановки, пользователь не
 * владеет активной задачей установки (`ownerFree`).
 */
export const waitingInQueue: SQL = and(
  eq(sessions.state, "queued"),
  isNull(sessions.stopRequestedAt),
  ownerFree,
)!;

/**
 * Порядок размещения (спека 2026-11-10 §5): приоритет тарифа по убыванию,
 * затем время входа в очередь (`created_at`; после установки сессия его
 * сохраняет и не уходит в хвост), при равенстве — `id` (как `rankQueue`).
 */
export const queueOrder = [
  desc(sessions.queuePriority),
  asc(sessions.createdAt),
  asc(sessions.id),
] as const;
