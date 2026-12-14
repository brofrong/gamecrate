import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { InstallStage, SessionStage } from "../session";

/** Фаза запуска от нажатия «Играть» до окна игры; `cloud` — ожидание облачного сервера. */
export const AdminLaunchPhase = Schema.Literals([
  "queue",
  "cloud",
  "install",
  "afterInstall",
  "launch",
]);
export type AdminLaunchPhase = typeof AdminLaunchPhase.Type;

/** Этап внутри фазы: этап запуска у `launch`, этап установки у `install`. */
export const AdminLaunchStage = Schema.Union([SessionStage, InstallStage]);
export type AdminLaunchStage = typeof AdminLaunchStage.Type;

/** Период от «сейчас» по времени нажатия: сутки, 7 и 30 дней. */
export const AdminLaunchesQuery = Schema.Struct({
  period: Schema.Literals(["day", "week", "month"]),
  install: Schema.optional(Schema.Literals(["with", "without"])),
  store: Schema.optional(Schema.Literals(["steam", "epic", "own"])),
  appId: Schema.optional(Schema.Int),
});
export type AdminLaunchesQuery = typeof AdminLaunchesQuery.Type;

export const AdminLaunchStep = Schema.Struct({
  phase: AdminLaunchPhase,
  stage: Schema.NullOr(AdminLaunchStage),
});
export type AdminLaunchStep = typeof AdminLaunchStep.Type;

/**
 * Один запуск. `played` — окно игры появилось, `gaveUp` — сессия кончилась без окна и без
 * ошибки, `inProgress` — ещё идёт. `totalMs` — до окна, до конца или до «сейчас».
 */
export const AdminLaunch = Schema.Struct({
  sessionId: Schema.String,
  appId: Schema.Int,
  gameName: Schema.String,
  user: Schema.String,
  createdAt: Schema.String,
  outcome: Schema.Literals(["played", "gaveUp", "failed", "inProgress"]),
  failReason: Schema.NullOr(Schema.String),
  brokeAt: Schema.NullOr(AdminLaunchStep),
  totalMs: Schema.Int,
  withInstall: Schema.Boolean,
  phases: Schema.Array(
    Schema.Struct({
      phase: AdminLaunchPhase,
      startedAt: Schema.String,
      ms: Schema.Int,
    }),
  ),
  launchStages: Schema.Array(
    Schema.Struct({ stage: SessionStage, ms: Schema.Int }),
  ),
  installStages: Schema.Array(
    Schema.Struct({ stage: InstallStage, ms: Schema.Int }),
  ),
});
export type AdminLaunch = typeof AdminLaunch.Type;

export const AdminLaunchStat = Schema.Struct({
  medianMs: Schema.Int,
  p90Ms: Schema.Int,
  count: Schema.Int,
});
export type AdminLaunchStat = typeof AdminLaunchStat.Type;

/**
 * Сводка только по дошедшим до игры; в строку фазы или этапа входят запуски, где она длилась
 * не меньше 5 с. `finished` — дошедшие и не дошедшие, без идущих.
 */
export const AdminLaunchSummary = Schema.Struct({
  toPlay: Schema.NullOr(AdminLaunchStat),
  rows: Schema.Array(
    Schema.Struct({
      phase: AdminLaunchPhase,
      stage: Schema.NullOr(AdminLaunchStage),
      medianMs: Schema.Int,
      p90Ms: Schema.Int,
      count: Schema.Int,
    }),
  ),
  notPlayed: Schema.Int,
  finished: Schema.Int,
  topBreak: Schema.NullOr(
    Schema.Struct({
      phase: AdminLaunchPhase,
      stage: Schema.NullOr(AdminLaunchStage),
      count: Schema.Int,
    }),
  ),
});
export type AdminLaunchSummary = typeof AdminLaunchSummary.Type;

/** `games` — игры с запусками за период, для фильтра. */
export const AdminLaunches = Schema.Struct({
  summary: AdminLaunchSummary,
  launches: Schema.Array(AdminLaunch),
  games: Schema.Array(
    Schema.Struct({ appId: Schema.Int, name: Schema.String }),
  ),
});
export type AdminLaunches = typeof AdminLaunches.Type;

export const launchesRpcs = {
  list: Rpc.make("admin.launches.list", {
    payload: AdminLaunchesQuery,
    success: AdminLaunches,
  }),
};
