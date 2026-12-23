// Группа `admin.*`: только для роли admin. Схемы и методы лежат по областям;
// здесь — сборка группы и публичные экспорты.
import { RpcGroup } from "effect/rpc";
import { AdminMiddleware, AuthMiddleware } from "../auth";
import { classesRpcs as classes } from "./classes";
import { cloudRpcs as cloud } from "./cloud";
import { feedbackRpcs as feedback } from "./feedback";
import { gamesRpcs as games } from "./games";
import { installsRpcs as installs } from "./installs";
import { launchesRpcs as launches } from "./launches";
import { logsRpcs as logs } from "./logs";
import { ownGamesRpcs as ownGames } from "./ownGames";
import { regionsRpcs as regions } from "./regions";
import { sessionsRpcs as sessions } from "./sessions";
import { settingsRpcs as settings } from "./settings";
import { hourPacksRpcs as hourPacks, tariffsRpcs as tariffs } from "./tariffs";
import { usersRpcs as users } from "./users";
import { workersRpcs as workers } from "./workers";

export {
  AdminCloudArchiveServer,
  AdminCloudServer,
  AdminCloudView,
  AdminSharedSpace,
} from "./cloud";
export { AdminWorkerClass } from "./classes";
export { AdminFeedback, AdminFeedbackImage } from "./feedback";
export {
  AdminEgsGame,
  AdminGame,
  AdminGameMetricsRow,
  AdminGameRequirements,
  AdminGames,
  AdminOwnGame,
  AdminSharedVersion,
  Requirements,
} from "./games";
export { AdminInstall, AdminInstalls } from "./installs";
export {
  AdminLaunch,
  AdminLaunches,
  AdminLaunchesQuery,
  AdminLaunchPhase,
  AdminLaunchStage,
  AdminLaunchStat,
  AdminLaunchStep,
  AdminLaunchSummary,
} from "./launches";
export { AdminLogLine, AdminLogsPage, AdminLogsQuery } from "./logs";
export {
  AdminOwnGameCopy,
  AdminOwnGameDetail,
  AdminOwnGameVersion,
} from "./ownGames";
export { AdminRegion } from "./regions";
export { AdminSession } from "./sessions";
export { AdminUser, AdminUserEpic, AdminUserPlan } from "./users";
export { AdminWorker, WORKER_ONLINE_MS } from "./workers";

// Порядок методов — как в развёрнутой группе, не переставлять.
//
// Порядок мидлваров важен: добавленный последним выполняется первым — сначала
// AuthMiddleware кладёт CurrentUser, затем AdminMiddleware проверяет роль.
export const AdminRpcs = RpcGroup.make(
  settings.ping,
  settings.get,
  settings.update,
  workers.list,
  workers.setDraining,
  sessions.list,
  sessions.health,
  sessions.stop,
  games.list,
  games.delete,
  games.requirements,
  games.setRequirements,
  games.setPublished,
  installs.list,
  installs.cancel,
  users.list,
  users.setRole,
  users.setBlocked,
  users.resetSteamLogin,
  users.plan,
  users.grantTariff,
  users.revokeTariff,
  users.addMinutes,
  classes.list,
  classes.create,
  classes.rename,
  classes.move,
  classes.delete,
  workers.setClass,
  regions.list,
  regions.create,
  regions.update,
  regions.delete,
  workers.create,
  workers.issueCode,
  workers.revoke,
  workers.setRegion,
  tariffs.list,
  tariffs.create,
  tariffs.update,
  tariffs.setDefault,
  tariffs.setArchived,
  hourPacks.list,
  hourPacks.create,
  hourPacks.update,
  hourPacks.setArchived,
  cloud.get,
  cloud.update,
  cloud.addServer,
  cloud.deleteServer,
  settings.egsGet,
  settings.egsUpdate,
  games.setEgsBlocked,
  users.resetEpic,
  logs.list,
  cloud.archive,
  games.deleteShared,
  launches.list,
  ownGames.get,
  ownGames.create,
  ownGames.saveCard,
  ownGames.retryCopy,
  ownGames.delete,
  ownGames.startUpload,
  ownGames.uploadStatus,
  ownGames.completeUpload,
  ownGames.cancelUpload,
  feedback.list,
  feedback.setConfirmed,
)
  .middleware(AdminMiddleware)
  .middleware(AuthMiddleware);
