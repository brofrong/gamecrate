import { Schema } from "effect";
import { Rpc } from "effect/rpc";

/**
 * Пара сервер–игра: библиотека у каждого сервера своя. `activeSessions` не считает
 * `queued`/`installing` — они ещё ни к одному серверу не относятся. `installing` — есть
 * активная задача установки на этот сервер; `deleting` — админ уже попросил удалить.
 * `deleteError` — текст агента о последнем неудачном удалении, без секретов.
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
 * `installedVersion` — сборка Legendary на этом сервере.
 * `latestVersion` — ветка `Live`, `null` — каталог её ещё не узнал; отличается от
 * `installedVersion` — пора переустановить. `appName: null` — каталог не знает `appId`
 * (строка попала по диапазону). `blockedReason` — игра закрыта игрокам, текст вместо кнопки
 * запуска. `thirdParty` — DRM/лончер поверх EGS (EAC, Denuvo online).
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
 * `workers` — где раскатана именно эта версия (по `WorkerStats`); `copies*` — копии текущей
 * версии по таблице копий; `version: null` — готовой версии нет; `uploading` — идёт загрузка.
 */
export const AdminOwnGame = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  slug: Schema.String,
  version: Schema.NullOr(Schema.String),
  published: Schema.Boolean,
  workers: Schema.Array(Schema.String),
  launches: Schema.Int,
  lastLaunchAt: Schema.NullOr(Schema.String),
  activeSessions: Schema.Int,
  copiesReady: Schema.Int,
  copiesTotal: Schema.Int,
  copiesFailed: Schema.Int,
  uploading: Schema.Boolean,
});
export type AdminOwnGame = typeof AdminOwnGame.Type;

/**
 * Версия игры в общей библиотеке облачных серверов; `stale` — у игры есть версия новее,
 * `activeSessions` — сессии на этой версии на любом сервере.
 */
export const AdminSharedVersion = Schema.Struct({
  id: Schema.String,
  appId: Schema.Int,
  name: Schema.String,
  buildId: Schema.String,
  sizeBytes: Schema.Number,
  publishedAt: Schema.String,
  lastLaunchAt: Schema.NullOr(Schema.String),
  launches: Schema.Int,
  activeSessions: Schema.Int,
  stale: Schema.Boolean,
  deleting: Schema.Boolean,
  deleteError: Schema.NullOr(Schema.String),
});
export type AdminSharedVersion = typeof AdminSharedVersion.Type;

/**
 * `shared: null` — галочка общей библиотеки выключена и версий в ней нет.
 * `service` — служебные пакеты (Proton, Steam Linux Runtime) первого `gamestore`, их не
 * удаляют; `null` — нет такого воркера или снимка его библиотеки. `egs` удаляются тем же
 * `admin.games.delete`.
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
  shared: Schema.NullOr(
    Schema.Struct({
      usedBytes: Schema.Number,
      totalBytes: Schema.Number,
      versions: Schema.Array(AdminSharedVersion),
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
  // Только помечает: удаляет оркестратор. `inUse` — занята сессией или установкой.
  delete: Rpc.make("admin.games.delete", {
    payload: Schema.Struct({ workerId: Schema.String, appId: Schema.Int }),
    success: Schema.Literals(["started", "inUse", "notFound"]),
  }),
  // Только помечает, как `delete`; `inUse` — версия в сессии на любом сервере.
  deleteShared: Rpc.make("admin.games.deleteShared", {
    payload: Schema.Struct({ versionId: Schema.String }),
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
  setPublished: Rpc.make("admin.games.setPublished", {
    payload: Schema.Struct({ appId: Schema.Int, published: Schema.Boolean }),
    success: Schema.Literals(["ok", "notFound"]),
  }),
  // `reason: null` открывает игру. Нет строки каталога — не ошибка.
  setEgsBlocked: Rpc.make("admin.games.setEgsBlocked", {
    payload: Schema.Struct({
      appId: Schema.Int,
      reason: Schema.NullOr(Schema.String),
    }),
  }),
};
