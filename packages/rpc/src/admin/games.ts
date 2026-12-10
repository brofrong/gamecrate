// Игры на серверах, свои сборки и требования к железу (`admin.games.*`).
import { Schema } from "effect";
import { Rpc } from "effect/rpc";

/**
 * Игра в библиотеке одного сервера: строка — пара сервер–игра (библиотека у
 * каждого сервера своя), все поля — по этому серверу. `activeSessions` не
 * считает ещё не размещённые сессии (`queued`/`installing`): они ни к одному
 * серверу не относятся. `installing` — есть активная задача установки этой
 * игры на этот сервер; `deleting` — админ попросил удалить (кнопка
 * «Удалить» уже неактивна). `deleteError` — причина последнего неудачного
 * удаления (текст агента, без секретов).
 */
export const AdminGame = Schema.Struct({
  workerId: Schema.String,
  appId: Schema.Int,
  name: Schema.String,
  sizeBytes: Schema.Number,
  installedAt: Schema.String,
  lastLaunchAt: Schema.NullOr(Schema.String),
  launches: Schema.Int,
  activeSessions: Schema.Int,
  installing: Schema.Boolean,
  deleting: Schema.Boolean,
  deleteError: Schema.NullOr(Schema.String),
});
export type AdminGame = typeof AdminGame.Type;

/**
 * Игра Epic Games Store на сервере: поля `AdminGame` плюс версии.
 * `installedVersion` — сборка Legendary на этом сервере, `latestVersion` —
 * последняя известная версия ветки `Live` (`null` — каталог её ещё не узнал);
 * разные версии — игру стоит переустановить. `appName` — `null`, если каталог
 * уже не знает этот `appId` (в `egs` строка попадает по диапазону `appId`).
 * `blockedReason` — игра закрыта игрокам, текст показывается вместо кнопки
 * запуска. `thirdParty` — DRM/лончер поверх EGS (EAC, Denuvo online и т. п.).
 */
export const AdminEgsGame = Schema.Struct({
  workerId: Schema.String,
  appId: Schema.Int,
  name: Schema.String,
  sizeBytes: Schema.Number,
  installedAt: Schema.String,
  lastLaunchAt: Schema.NullOr(Schema.String),
  launches: Schema.Int,
  activeSessions: Schema.Int,
  installing: Schema.Boolean,
  deleting: Schema.Boolean,
  deleteError: Schema.NullOr(Schema.String),
  installedVersion: Schema.String,
  latestVersion: Schema.NullOr(Schema.String),
  appName: Schema.NullOr(Schema.String),
  blockedReason: Schema.NullOr(Schema.String),
  thirdParty: Schema.NullOr(Schema.String),
});
export type AdminEgsGame = typeof AdminEgsGame.Type;

/**
 * Своя сборка вне Steam: текущий пакет `slug`/`version`. `workers` — воркеры с
 * ролью `worker`, у которых раскатан именно этот пакет (устаревшая версия не
 * считается). Раскатка — отдельный процесс на воркере, поэтому полей
 * установки и удаления здесь нет.
 */
export const AdminOwnGame = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  slug: Schema.String,
  version: Schema.String,
  published: Schema.Boolean,
  workers: Schema.Array(Schema.String),
  launches: Schema.Int,
  lastLaunchAt: Schema.NullOr(Schema.String),
  activeSessions: Schema.Int,
});
export type AdminOwnGame = typeof AdminOwnGame.Type;

/**
 * Вкладка «Игры». `service` — служебные пакеты первого воркера `gamestore`
 * (Proton, Steam Linux Runtime и т. п.), их никогда не удаляют; `null` — у
 * него ещё нет снимка библиотеки или такого воркера нет. `egs` — пары
 * сервер–игра из диапазона `appId` EGS; удаляются тем же `admin.games.delete`,
 * что и Steam. У `own` удаления и установки с вкладки нет.
 */
export const AdminGames = Schema.Struct({
  games: Schema.Array(AdminGame),
  own: Schema.Array(AdminOwnGame),
  egs: Schema.Array(AdminEgsGame),
  service: Schema.NullOr(
    Schema.Struct({
      count: Schema.Int,
      sizeBytes: Schema.Number,
      names: Schema.Array(Schema.String),
    }),
  ),
});
export type AdminGames = typeof AdminGames.Type;

/**
 * Минимумы железа игры на слот; `0` — «не важно». Зеркало `Requirements` из
 * `@cg/db`: `rpc` не зависит от `db`, поэтому схема заведена отдельно.
 */
export const Requirements = Schema.Struct({
  minVramBytes: Schema.Number,
  minRamBytes: Schema.Number,
  minCpuThreads: Schema.Int,
});
export type Requirements = typeof Requirements.Type;

/**
 * Замеры игры на одной модели GPU по сессиям дольше `MIN_GAME_SECONDS`.
 * `*P95` — `null`, если ресурс не снялся ни на одной сессии группы.
 * `crashShare`/`otherShare` — доли `crash` и `error`/`unknown` (0..1).
 * `perSlotVramBytes` — видеопамять карты на слот (максимум по воркерам
 * группы), `null` — железо воркера неизвестно.
 */
export const AdminGameMetricsRow = Schema.Struct({
  gpuName: Schema.String,
  className: Schema.NullOr(Schema.String),
  sessions: Schema.Int,
  vramP95: Schema.NullOr(Schema.Number),
  ramP95: Schema.NullOr(Schema.Number),
  cpuP95: Schema.NullOr(Schema.Number),
  gpuUtilP95: Schema.NullOr(Schema.Number),
  crashShare: Schema.Number,
  otherShare: Schema.Number,
  vramSources: Schema.Array(Schema.Literals(["process", "gpu_total"])),
  perSlotVramBytes: Schema.NullOr(Schema.Number),
});
export type AdminGameMetricsRow = typeof AdminGameMetricsRow.Type;

/**
 * Требования и замеры игры. `requirements` — `null`, если строки нет.
 * `overall` — те же p95 по всем сессиям игры вместе: из них веб предлагает
 * требования.
 */
export const AdminGameRequirements = Schema.Struct({
  requirements: Schema.NullOr(Requirements),
  rows: Schema.Array(AdminGameMetricsRow),
  overall: Schema.Struct({
    sessions: Schema.Int,
    vramP95: Schema.NullOr(Schema.Number),
    ramP95: Schema.NullOr(Schema.Number),
    cpuP95: Schema.NullOr(Schema.Number),
  }),
});
export type AdminGameRequirements = typeof AdminGameRequirements.Type;

export const gamesRpcs = {
  list: Rpc.make("admin.games.list", { success: AdminGames }),
  // Пометить игру на одном сервере к удалению (удалит оркестратор). Занята
  // активной сессией или установкой — `"inUse"`.
  delete: Rpc.make("admin.games.delete", {
    payload: Schema.Struct({ workerId: Schema.String, appId: Schema.Int }),
    success: Schema.Literals(["started", "inUse", "notFound"]),
  }),
  requirements: Rpc.make("admin.games.requirements", {
    payload: Schema.Struct({ appId: Schema.Int }),
    success: AdminGameRequirements,
  }),
  // `requirements: null` удаляет строку. Всегда `true`: существование игры не
  // проверяется.
  setRequirements: Rpc.make("admin.games.setRequirements", {
    payload: Schema.Struct({
      appId: Schema.Int,
      requirements: Schema.NullOr(Requirements),
    }),
    success: Schema.Boolean,
  }),
  // Открыть или закрыть свою сборку игрокам.
  setPublished: Rpc.make("admin.games.setPublished", {
    payload: Schema.Struct({ appId: Schema.Int, published: Schema.Boolean }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  // Закрыть игру EGS игрокам (`reason` показывается вместо кнопки запуска) или
  // открыть (`null`). Нет строки каталога — не ошибка.
  setEgsBlocked: Rpc.make("admin.games.setEgsBlocked", {
    payload: Schema.Struct({
      appId: Schema.Int,
      reason: Schema.NullOr(Schema.String),
    }),
  }),
};
