// Полные заглушки RPC-атомов фич (`src/features/<фича>/rpc.ts`) и `src/features/auth/client.ts` для
// `mock.module`.
//
// `mock.module` в Bun подменяет модуль на весь прогон `bun test`, а не на файл: какой
// файл подменил последним, того набор имён и видят модули, загруженные позже. При
// `--randomize` порядок файлов случаен — если в подмене нет имени, которое импортирует
// загружаемый позже компонент, падает «Export named … not found». Поэтому RPC подменяется
// только через `mockRpc` (полные заглушки всех фич, поверх — свои атомы), а `src/features/auth/client.ts` —
// подменой, которая начинается с `...authStub()`. Что наборы имён совпадают с настоящими —
// проверяет `moduleStubs.test.ts`. `src/shared/rpc` не подменяется: атомы фич строятся на
// настоящем `Api`, а сокет открывается только при чтении атома.
import { mock } from "bun:test";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";

const query = () => Atom.make(AsyncResult.initial());
const queryFamily = () => Atom.family((_key: unknown) => query());
const mutation = () => Atom.fn((_arg: unknown) => Effect.succeed(undefined));

const libraryKeys = ["library"] as const;
const achievementKeys = ["achievements"] as const;
const profileKeys = ["profile"] as const;
const epicKeys = ["epic"] as const;
const sessionKeys = ["session"] as const;
const settingsKeys = ["settings"] as const;
const adminKeys = ["admin"] as const;
const streamSettingsKeys = ["streamSettings"] as const;
const feedbackKeys = ["feedback"] as const;

/**
 * Экспорты `src/features/<фича>/rpc.ts` по фичам: запросы — `initial`, мутации — успех без
 * значения, `…Args` — как настоящие.
 */
export const rpcStubs = {
  auth: () => ({
    meAtom: query(),
    providersAtom: query(),
  }),
  account: () => ({
    startSteamLoginAtom: mutation(),
    steamLoginStatusAtom: mutation(),
    epicStatusAtom: query(),
    startEpicLoginAtom: mutation(),
    epicLoginStatusAtom: mutation(),
    cancelEpicLoginAtom: mutation(),
    unlinkEpicAtom: mutation(),
    unlinkEpicArgs: { payload: undefined, reactivityKeys: epicKeys },
    refreshEpicAtom: mutation(),
    refreshEpicArgs: {
      payload: undefined,
      reactivityKeys: [...epicKeys, ...libraryKeys],
    },
  }),
  profile: () => ({
    profileAtom: query(),
    signOutDeviceAtom: mutation(),
    signOutDeviceArgs: (id: string) => ({
      payload: { id },
      reactivityKeys: profileKeys,
    }),
    signOutOthersAtom: mutation(),
    signOutOthersArgs: { payload: undefined, reactivityKeys: profileKeys },
    requestDeletionAtom: mutation(),
    deleteAccountAtom: mutation(),
  }),
  library: () => ({
    libraryAtom: query(),
    refreshLibraryAtom: mutation(),
    refreshLibraryArgs: { payload: undefined, reactivityKeys: libraryKeys },
    recentAtom: query(),
    trendingAtom: query(),
    gameAtom: queryFamily(),
  }),
  achievements: () => ({
    achievementsAtom: query(),
    unopenedAtom: query(),
    openAchievementAtom: mutation(),
    openAchievementArgs: (id: string) => ({
      payload: { id },
      reactivityKeys: achievementKeys,
    }),
    siteEventAtom: mutation(),
    siteEventArgs: (what: string) => ({
      payload: { what },
      reactivityKeys: achievementKeys,
    }),
    wantedAtom: mutation(),
    playReportAtom: mutation(),
  }),
  plans: () => ({
    accountPlanAtom: query(),
  }),
  time: () => ({
    timeSummaryAtom: queryFamily(),
    monthAchievementsAtom: queryFamily(),
  }),
  session: () => ({
    activeSessionAtom: query(),
    startSessionAtom: mutation(),
    startSessionArgs: (appId: number) => ({
      payload: { appId },
      reactivityKeys: sessionKeys,
    }),
    sessionWatchAtom: queryFamily(),
    heartbeatAtom: mutation(),
    reportStreamAtom: mutation(),
    stopSessionAtom: mutation(),
    sessionWindowsAtom: mutation(),
    focusWindowAtom: mutation(),
    streamSettingsAtom: query(),
    saveStreamSettingsAtom: mutation(),
    saveStreamSettingsArgs: (settings: unknown) => ({
      payload: settings,
      reactivityKeys: streamSettingsKeys,
    }),
  }),
  feedback: () => ({
    feedbackPendingAtom: query(),
    dismissFeedbackAtom: mutation(),
    dismissFeedbackArgs: (sessionId: string) => ({
      payload: { sessionId },
      reactivityKeys: feedbackKeys,
    }),
    submitSurveyAtom: mutation(),
    submitSurveyArgs: (
      sessionId: string,
      answers: unknown,
      images: unknown,
    ) => ({
      payload: { sessionId, answers, images },
      reactivityKeys: feedbackKeys,
    }),
    reportBugAtom: mutation(),
  }),
  share: () => ({
    shareWatchAtom: queryFamily(),
    shareCreateAtom: mutation(),
    shareSetGuestAtom: mutation(),
    shareKickAtom: mutation(),
    shareTakeBackAtom: mutation(),
  }),
  admin: () => ({
    adminPingAtom: query(),
    sessionSettingsAtom: query(),
    updateSessionSettingsAtom: mutation(),
    updateSessionSettingsArgs: (payload: unknown) => ({
      payload,
      reactivityKeys: settingsKeys,
    }),
    adminWorkersAtom: query(),
    adminSessionsAtom: queryFamily(),
    adminSessionHealthAtom: queryFamily(),
    adminLaunchesAtom: queryFamily(),
    adminFeedbackAtom: queryFamily(),
    adminConfirmBugAtom: mutation(),
    adminConfirmBugArgs: (id: string, confirmed: boolean) => ({
      payload: { id, confirmed },
      reactivityKeys: adminKeys,
    }),
    adminStopSessionAtom: mutation(),
    adminStopSessionArgs: (sessionId: string) => ({
      payload: { sessionId },
      reactivityKeys: adminKeys,
    }),
    adminSetDrainingAtom: mutation(),
    adminSetDrainingArgs: (workerId: string, draining: boolean) => ({
      payload: { workerId, draining },
      reactivityKeys: adminKeys,
    }),
    adminClassesAtom: query(),
    adminCreateClassAtom: mutation(),
    adminCreateClassArgs: (name: string) => ({
      payload: { name },
      reactivityKeys: adminKeys,
    }),
    adminRenameClassAtom: mutation(),
    adminRenameClassArgs: (id: string, name: string) => ({
      payload: { id, name },
      reactivityKeys: adminKeys,
    }),
    adminMoveClassAtom: mutation(),
    adminMoveClassArgs: (id: string, direction: "up" | "down") => ({
      payload: { id, direction },
      reactivityKeys: adminKeys,
    }),
    adminDeleteClassAtom: mutation(),
    adminDeleteClassArgs: (id: string) => ({
      payload: { id },
      reactivityKeys: adminKeys,
    }),
    adminSetWorkerClassAtom: mutation(),
    adminSetWorkerClassArgs: (workerId: string, classId: string | null) => ({
      payload: { workerId, classId },
      reactivityKeys: adminKeys,
    }),
    adminRegionsAtom: query(),
    adminCreateRegionAtom: mutation(),
    adminCreateRegionArgs: (code: string, name: string) => ({
      payload: { code, name },
      reactivityKeys: adminKeys,
    }),
    adminUpdateRegionAtom: mutation(),
    adminUpdateRegionArgs: (id: string, name: string, position: number) => ({
      payload: { id, name, position },
      reactivityKeys: adminKeys,
    }),
    adminDeleteRegionAtom: mutation(),
    adminDeleteRegionArgs: (id: string) => ({
      payload: { id },
      reactivityKeys: adminKeys,
    }),
    adminCreateWorkerAtom: mutation(),
    adminCreateWorkerArgs: (id: string, regionId: string) => ({
      payload: { id, regionId },
      reactivityKeys: adminKeys,
    }),
    adminIssueWorkerCodeAtom: mutation(),
    adminIssueWorkerCodeArgs: (workerId: string) => ({
      payload: { workerId },
      reactivityKeys: adminKeys,
    }),
    adminRevokeWorkerAtom: mutation(),
    adminRevokeWorkerArgs: (workerId: string) => ({
      payload: { workerId },
      reactivityKeys: adminKeys,
    }),
    adminSetWorkerRegionAtom: mutation(),
    adminSetWorkerRegionArgs: (workerId: string, regionId: string | null) => ({
      payload: { workerId, regionId },
      reactivityKeys: adminKeys,
    }),
    adminGamesAtom: query(),
    adminDeleteGameAtom: mutation(),
    adminDeleteGameArgs: (appId: number) => ({
      payload: { appId },
      reactivityKeys: adminKeys,
    }),
    adminDeleteSharedVersionAtom: mutation(),
    adminDeleteSharedVersionArgs: (versionId: string) => ({
      payload: { versionId },
      reactivityKeys: adminKeys,
    }),
    adminGameRequirementsAtom: queryFamily(),
    adminSetGameRequirementsAtom: mutation(),
    adminSetGameRequirementsArgs: (appId: number, requirements: unknown) => ({
      payload: { appId, requirements },
      reactivityKeys: adminKeys,
    }),
    adminSetOwnGamePublishedAtom: mutation(),
    adminSetOwnGamePublishedArgs: (appId: number, published: boolean) => ({
      payload: { appId, published },
      reactivityKeys: adminKeys,
    }),
    adminCreateOwnGameAtom: mutation(),
    adminCreateOwnGameArgs: (name: string, slug: string) => ({
      payload: { name, slug },
      reactivityKeys: adminKeys,
    }),
    adminSaveOwnGameCardAtom: mutation(),
    adminSaveOwnGameCardArgs: (card: unknown) => ({
      payload: card,
      reactivityKeys: adminKeys,
    }),
    adminStartOwnUploadAtom: mutation(),
    adminStartOwnUploadArgs: (start: unknown) => ({
      payload: start,
      reactivityKeys: adminKeys,
    }),
    adminCompleteOwnUploadAtom: mutation(),
    adminCompleteOwnUploadArgs: (versionId: string) => ({
      payload: { versionId },
      reactivityKeys: adminKeys,
    }),
    adminCancelOwnUploadAtom: mutation(),
    adminCancelOwnUploadArgs: (versionId: string) => ({
      payload: { versionId },
      reactivityKeys: adminKeys,
    }),
    adminOwnGameAtom: queryFamily(),
    adminOwnUploadStatusAtom: mutation(),
    adminRetryOwnCopyAtom: mutation(),
    adminRetryOwnCopyArgs: (copyId: string) => ({
      payload: { copyId },
      reactivityKeys: adminKeys,
    }),
    adminDeleteOwnGameAtom: mutation(),
    adminDeleteOwnGameArgs: (appId: number) => ({
      payload: { appId },
      reactivityKeys: adminKeys,
    }),
    adminSetEgsBlockedAtom: mutation(),
    adminSetEgsBlockedArgs: (appId: number, reason: string | null) => ({
      payload: { appId, reason },
      reactivityKeys: adminKeys,
    }),
    adminInstallsAtom: query(),
    adminCancelInstallAtom: mutation(),
    adminCancelInstallArgs: (jobId: string) => ({
      payload: { jobId },
      reactivityKeys: adminKeys,
    }),
    adminUsersAtom: query(),
    adminSetRoleAtom: mutation(),
    adminSetRoleArgs: (userId: string, role: string) => ({
      payload: { userId, role },
      reactivityKeys: adminKeys,
    }),
    adminSetBlockedAtom: mutation(),
    adminSetBlockedArgs: (userId: string, blocked: boolean) => ({
      payload: { userId, blocked },
      reactivityKeys: adminKeys,
    }),
    adminResetSteamLoginAtom: mutation(),
    adminResetSteamLoginArgs: (userId: string) => ({
      payload: { userId },
      reactivityKeys: adminKeys,
    }),
    adminResetEpicAtom: mutation(),
    adminResetEpicArgs: (userId: string) => ({
      payload: { userId },
      reactivityKeys: adminKeys,
    }),
    adminTariffsAtom: query(),
    adminCreateTariffAtom: mutation(),
    adminCreateTariffArgs: (input: unknown) => ({
      payload: { input },
      reactivityKeys: adminKeys,
    }),
    adminUpdateTariffAtom: mutation(),
    adminUpdateTariffArgs: (id: string, input: unknown) => ({
      payload: { id, input },
      reactivityKeys: adminKeys,
    }),
    adminSetTariffDefaultAtom: mutation(),
    adminSetTariffDefaultArgs: (id: string) => ({
      payload: { id },
      reactivityKeys: adminKeys,
    }),
    adminSetTariffArchivedAtom: mutation(),
    adminSetTariffArchivedArgs: (id: string, archived: boolean) => ({
      payload: { id, archived },
      reactivityKeys: adminKeys,
    }),
    adminHourPacksAtom: query(),
    adminCreateHourPackAtom: mutation(),
    adminCreateHourPackArgs: (input: unknown) => ({
      payload: { input },
      reactivityKeys: adminKeys,
    }),
    adminUpdateHourPackAtom: mutation(),
    adminUpdateHourPackArgs: (id: string, input: unknown) => ({
      payload: { id, input },
      reactivityKeys: adminKeys,
    }),
    adminSetHourPackArchivedAtom: mutation(),
    adminSetHourPackArchivedArgs: (id: string, archived: boolean) => ({
      payload: { id, archived },
      reactivityKeys: adminKeys,
    }),
    adminUserPlanAtom: queryFamily(),
    adminGrantTariffAtom: mutation(),
    adminGrantTariffArgs: (
      userId: string,
      tariffId: string,
      endsAt: string | null,
    ) => ({
      payload: { userId, tariffId, endsAt },
      reactivityKeys: adminKeys,
    }),
    adminRevokeTariffAtom: mutation(),
    adminRevokeTariffArgs: (userId: string) => ({
      payload: { userId },
      reactivityKeys: adminKeys,
    }),
    adminAddMinutesAtom: mutation(),
    adminAddMinutesArgs: (
      userId: string,
      minutes: number,
      comment: string,
    ) => ({
      payload: { userId, minutes, comment },
      reactivityKeys: adminKeys,
    }),
    adminCloudAtom: query(),
    adminCloudArchiveAtom: query(),
    adminUpdateCloudSettingsAtom: mutation(),
    adminUpdateCloudSettingsArgs: (settings: unknown) => ({
      payload: settings,
      reactivityKeys: adminKeys,
    }),
    adminAddCloudServerAtom: mutation(),
    adminAddCloudServerArgs: { payload: undefined, reactivityKeys: adminKeys },
    adminDeleteCloudServerAtom: mutation(),
    adminDeleteCloudServerArgs: (id: string) => ({
      payload: { id },
      reactivityKeys: adminKeys,
    }),
    adminEgsAtom: query(),
    adminUpdateEgsAtom: mutation(),
    adminUpdateEgsArgs: (settings: unknown) => ({
      payload: settings,
      reactivityKeys: adminKeys,
    }),
    adminLogsListAtom: mutation(),
  }),
};

/** Подменяемые модули: путь `rpc.ts` фичи и её заглушка. */
export const rpcModules = Object.entries(rpcStubs).map(([feature, stub]) => ({
  file: `../src/features/${feature}/rpc.ts`,
  stub: (): Record<string, unknown> => stub(),
}));

/**
 * Подменить `rpc.ts` всех фич сразу: каждая подмена — полная заглушка своей фичи, поверх —
 * имена из `overrides`, которые экспортирует эта фича. Имя, которого нет ни в одной фиче,
 * роняет импорт: опечатка не должна тихо оставлять заглушку. `overrides` зовётся один раз —
 * атомы, созданные в ней, общие для всех модулей.
 */
export const mockRpc = (
  overrides: () => Record<string, unknown> = () => ({}),
) => {
  let cached: Record<string, unknown> | undefined;
  const values = () => {
    if (cached !== undefined) return cached;
    const value = overrides();
    const known = new Set(
      rpcModules.flatMap(({ stub }) => Object.keys(stub())),
    );
    const unknown = Object.keys(value).filter((name) => !known.has(name));
    if (unknown.length > 0)
      throw new Error(`mockRpc: нет в rpc.ts фич: ${unknown.join(", ")}`);
    cached = value;
    return value;
  };
  for (const { file, stub } of rpcModules) {
    mock.module(fileURLToPath(new URL(file, import.meta.url)), () => {
      const base = stub();
      const own = Object.entries(values()).filter(([name]) => name in base);
      return { ...base, ...Object.fromEntries(own) };
    });
  }
};

/** Все экспорты `src/features/auth/client.ts`: без сети, ответы «успех» (`{ error: null }`, пустой список). */
export const authStub = () => ({
  authClient: {},
  signInWithProvider: async () => {},
  sendEmailCode: async () => ({ error: null }),
  signInWithEmailCode: async () => ({ error: null }),
  linkProvider: async () => {},
  unlinkProvider: async () => ({ error: null }),
  linkSteam: async () => {},
  listLinkedAccounts: async () => [],
  updateName: async () => ({ error: null }),
  requestEmailChange: async () => ({ data: null, error: null }),
  confirmEmailChange: async () => ({ data: null, error: null }),
  signOut: async () => {},
  createDesktopToken: async () => ({ error: "UNAUTHORIZED" }),
  currentAccount: async () => ({ kind: "guest" }),
  exchangeDesktopToken: async () => ({ error: null }),
});
