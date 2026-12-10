import { Schema } from "effect";
import { Rpc } from "effect/rpc";
import { installJobStates } from "../literals";
import { InstallStage } from "../session";

const InstallJobState = Schema.Literals(installJobStates);

/**
 * `workerId` — агент `gamestore`, `null` — задача ещё не выдана. `waitingSessions` — сколько
 * сессий в `installing` ждут эту задачу.
 */
export const AdminInstall = Schema.Struct({
  id: Schema.String,
  appId: Schema.Int,
  gameName: Schema.String,
  userName: Schema.String,
  workerId: Schema.NullOr(Schema.String),
  state: InstallJobState,
  stage: Schema.NullOr(InstallStage),
  bytesDownloaded: Schema.NullOr(Schema.Number),
  bytesTotal: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
  cancelRequested: Schema.Boolean,
  waitingSessions: Schema.Int,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type AdminInstall = typeof AdminInstall.Type;

/** `recent` — `done`/`failed` за 7 дней по `updatedAt`, новые сверху, не больше 50. */
export const AdminInstalls = Schema.Struct({
  active: Schema.Array(AdminInstall),
  recent: Schema.Array(AdminInstall),
});
export type AdminInstalls = typeof AdminInstalls.Type;

export const installsRpcs = {
  list: Rpc.make("admin.installs.list", { success: AdminInstalls }),
  // Причину ждущим сессиям ставит оркестратор; не активная задача — `false`.
  cancel: Rpc.make("admin.installs.cancel", {
    payload: Schema.Struct({ jobId: Schema.String }),
    success: Schema.Boolean,
  }),
};
