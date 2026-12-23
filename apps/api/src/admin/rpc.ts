// Хендлеры группы `admin.*` (доступ проверяет AdminMiddleware).
import { loadEgsSettings, saveEgsSettings } from "@cg/db";
import { AdminRpcs, CurrentUser } from "@cg/rpc";
import { DateTime, Effect } from "effect";
import {
  createOwnGame,
  deleteOwnGame,
  getOwnGame,
  retryOwnGameCopy,
  saveOwnGameCard,
} from "../ownGames/OwnGamesAdmin";
import {
  cancelUpload,
  completeUpload,
  startUpload,
  uploadStatus,
} from "../ownGames/uploads";
import {
  createClass,
  deleteClass,
  listClasses,
  moveClass,
  renameClass,
} from "./classes";
import {
  addCloudServer,
  adminCloudArchive,
  adminCloudGet,
  deleteCloudServer,
  updateCloudSettings,
} from "./cloud";
import { listFeedback, setBugConfirmed } from "./feedback";
import {
  deleteGame,
  deleteShared,
  listGames,
  setEgsBlocked,
  setPublished,
} from "./games";
import { cancelInstall, listInstalls } from "./installs";
import { adminLaunchesList } from "./launches";
import { adminLogsList } from "./logs";
import {
  createRegion,
  deleteRegion,
  listRegions,
  updateRegion,
} from "./regions";
import { adminGameRequirements, setRequirements } from "./requirements";
import { loadSessionSettings, saveSessionSettings } from "./settings";
import { sessionHealth } from "./sessionHealth";
import { adminStop, listSessions } from "./sessions";
import {
  createHourPack,
  createTariff,
  listHourPacks,
  listTariffs,
  setArchivedHourPack,
  setArchivedTariff,
  setDefaultTariff,
  updateHourPack,
  updateTariff,
} from "./tariffs";
import {
  addMinutes,
  grantTariff,
  loadUserPlan,
  revokeTariff,
} from "./userPlans";
import {
  listUsers,
  resetEpic,
  resetSteamLogin,
  setBlocked,
  setRole,
} from "./users";
import { createWorker, issueCode, revoke } from "./workerEnroll";
import { listWorkers, setClass, setDraining, setRegion } from "./workers";

export const AdminRpcHandlers = AdminRpcs.toLayer({
  "admin.ping": () => Effect.succeed("pong" as const),
  "admin.settings.get": () => loadSessionSettings,
  "admin.settings.update": (value) => saveSessionSettings(value),
  "admin.egs.get": () => loadEgsSettings,
  "admin.egs.update": (value) => saveEgsSettings(value),
  "admin.workers.list": () =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* listWorkers(now);
    }),
  "admin.workers.setDraining": ({ workerId, draining }) =>
    setDraining(workerId, draining),
  "admin.sessions.list": ({ failedOnly }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* listSessions(failedOnly, now);
    }),
  "admin.sessions.health": ({ sessionId }) => sessionHealth(sessionId),
  "admin.sessions.stop": ({ sessionId }) => adminStop(sessionId),
  "admin.games.list": () =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* listGames(now);
    }),
  "admin.games.delete": ({ workerId, appId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* deleteGame(workerId, appId, now);
    }),
  "admin.games.deleteShared": ({ versionId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* deleteShared(versionId, now);
    }),
  "admin.games.requirements": ({ appId }) => adminGameRequirements(appId),
  "admin.games.setRequirements": ({ appId, requirements }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      return yield* setRequirements(appId, current.id, requirements);
    }),
  "admin.games.setPublished": ({ appId, published }) =>
    setPublished(appId, published),
  "admin.games.setEgsBlocked": ({ appId, reason }) =>
    setEgsBlocked(appId, reason),
  "admin.installs.list": () =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* listInstalls(now);
    }),
  "admin.installs.cancel": ({ jobId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* cancelInstall(jobId, now);
    }),
  "admin.users.list": () =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* listUsers(now);
    }),
  "admin.users.setRole": ({ userId, role }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      return yield* setRole(current.id, userId, role);
    }),
  "admin.users.setBlocked": ({ userId, blocked }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const now = yield* DateTime.nowAsDate;
      return yield* setBlocked(current.id, userId, blocked, now);
    }),
  "admin.users.resetSteamLogin": ({ userId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* resetSteamLogin(userId, now);
    }),
  "admin.users.resetEpic": ({ userId }) => resetEpic(userId),
  "admin.users.plan": ({ userId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* loadUserPlan(userId, now);
    }),
  "admin.users.grantTariff": ({ userId, tariffId, endsAt }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const now = yield* DateTime.nowAsDate;
      return yield* grantTariff(
        userId,
        tariffId,
        endsAt === null ? null : new Date(endsAt),
        current.id,
        now,
      );
    }),
  "admin.users.revokeTariff": ({ userId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* revokeTariff(userId, now);
    }),
  "admin.users.addMinutes": ({ userId, minutes, comment }) =>
    Effect.gen(function* () {
      const current = yield* CurrentUser;
      const now = yield* DateTime.nowAsDate;
      return yield* addMinutes(userId, minutes, comment, current.id, now);
    }),
  "admin.classes.list": () => listClasses(),
  "admin.classes.create": ({ name }) => createClass(name),
  "admin.classes.rename": ({ id, name }) => renameClass(id, name),
  "admin.classes.move": ({ id, direction }) => moveClass(id, direction),
  "admin.classes.delete": ({ id }) => deleteClass(id),
  "admin.workers.setClass": ({ workerId, classId }) =>
    setClass(workerId, classId),
  "admin.regions.list": () => listRegions(),
  "admin.regions.create": ({ code, name }) => createRegion(code, name),
  "admin.regions.update": ({ id, name, position }) =>
    updateRegion(id, name, position),
  "admin.regions.delete": ({ id }) => deleteRegion(id),
  "admin.workers.create": ({ id, regionId }) => createWorker(id, regionId),
  "admin.workers.issueCode": ({ workerId }) => issueCode(workerId),
  "admin.workers.revoke": ({ workerId }) => revoke(workerId),
  "admin.workers.setRegion": ({ workerId, regionId }) =>
    setRegion(workerId, regionId),
  "admin.tariffs.list": () => listTariffs(),
  "admin.tariffs.create": ({ input }) => createTariff(input),
  "admin.tariffs.update": ({ id, input }) => updateTariff(id, input),
  "admin.tariffs.setDefault": ({ id }) => setDefaultTariff(id),
  "admin.tariffs.setArchived": ({ id, archived }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* setArchivedTariff(id, archived, now);
    }),
  "admin.hourPacks.list": () => listHourPacks(),
  "admin.hourPacks.create": ({ input }) => createHourPack(input),
  "admin.hourPacks.update": ({ id, input }) => updateHourPack(id, input),
  "admin.hourPacks.setArchived": ({ id, archived }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* setArchivedHourPack(id, archived, now);
    }),
  "admin.cloud.get": () =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* adminCloudGet(now);
    }),
  "admin.cloud.archive": () => adminCloudArchive(),
  "admin.cloud.update": (value) => updateCloudSettings(value),
  "admin.cloud.addServer": () => addCloudServer(),
  "admin.cloud.deleteServer": ({ id }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* deleteCloudServer(id, now);
    }),
  "admin.logs.list": (query) => adminLogsList(query),
  "admin.feedback.list": ({ kind }) => listFeedback(kind),
  "admin.feedback.setConfirmed": ({ id, confirmed }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* setBugConfirmed(id, confirmed, now);
    }),
  "admin.launches.list": (query) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* adminLaunchesList(query, now);
    }),
  "admin.ownGames.get": ({ appId }) => getOwnGame(appId),
  "admin.ownGames.create": (input) => createOwnGame(input),
  "admin.ownGames.saveCard": (input) => saveOwnGameCard(input),
  "admin.ownGames.retryCopy": ({ copyId }) => retryOwnGameCopy(copyId),
  "admin.ownGames.delete": ({ appId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* deleteOwnGame(appId, now);
    }),
  "admin.ownGames.startUpload": (input) => startUpload(input),
  "admin.ownGames.uploadStatus": ({ versionId }) => uploadStatus(versionId),
  "admin.ownGames.completeUpload": ({ versionId }) =>
    Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      return yield* completeUpload(versionId, now);
    }),
  "admin.ownGames.cancelUpload": ({ versionId }) => cancelUpload(versionId),
});
