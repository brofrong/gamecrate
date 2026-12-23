import type {
  AdminLaunchesQuery,
  CloudSettings,
  EgsSettings,
  FeedbackKind,
  HourPackInput,
  OwnGameControl,
  OwnGameImages,
  OwnGameSource,
  Requirements,
  Role,
  TariffInput,
} from "@cg/rpc";
import { Atom } from "effect/reactivity";
import { Api } from "@/shared/rpc";

export type OwnGameCard = {
  readonly appId: number;
  readonly name: string;
  readonly description: string;
  readonly controls: ReadonlyArray<OwnGameControl>;
  readonly source: OwnGameSource | null;
  readonly images: OwnGameImages;
};

export type OwnUploadStart = {
  readonly appId: number;
  readonly fileName: string;
  readonly sizeBytes: number;
  readonly command: string;
};

/** Проверка доступа к `admin.*` (только роль admin). */
export const adminPingAtom = Api.query("admin.ping", undefined);

const settingsKeys = ["settings"] as const;

export const sessionSettingsAtom = Api.query("admin.settings.get", undefined, {
  reactivityKeys: settingsKeys,
});
export const updateSessionSettingsAtom = Api.mutation("admin.settings.update");
export const updateSessionSettingsArgs = <A>(payload: A) =>
  ({ payload, reactivityKeys: settingsKeys }) as const;

/** Ключ реактивности воркеров и сессий админки: «Остановить»/обслуживание перезапрашивают списки. */
const adminKeys = ["admin"] as const;

/** Воркеры со снимками железа/загрузки и активными сессиями (вкладка «Воркеры», опрос раз в 5 с). */
export const adminWorkersAtom = Api.query("admin.workers.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Активные и недавние сессии; `true` — только сбои («Последние сбои», «Только сбои»). */
export const adminSessionsAtom = Atom.family((failedOnly: boolean) =>
  Api.query(
    "admin.sessions.list",
    { failedOnly },
    { reactivityKeys: adminKeys },
  ),
);

/** Замеры стрима и кадры игры одной сессии. */
export const adminSessionHealthAtom = Atom.family((sessionId: string) =>
  Api.query("admin.sessions.health", { sessionId }),
);

/** Время от «Играть» до окна игры по фазам за период (вкладка «Запуски»); ключ — фильтр целиком. */
export const adminLaunchesAtom = Atom.family((query: AdminLaunchesQuery) =>
  Api.query("admin.launches.list", query, { reactivityKeys: adminKeys }),
);

/** Отзывы игроков, новые сверху; `all` — опросы и баг-репорты вместе. */
export const adminFeedbackAtom = Atom.family((kind: FeedbackKind | "all") =>
  Api.query("admin.feedback.list", kind === "all" ? {} : { kind }, {
    reactivityKeys: adminKeys,
  }),
);

/** Отметка «это правда ошибка» у баг-репорта. */
export const adminConfirmBugAtom = Api.mutation("admin.feedback.setConfirmed");
export const adminConfirmBugArgs = (id: string, confirmed: boolean) =>
  ({ payload: { id, confirmed }, reactivityKeys: adminKeys }) as const;

/** «Остановить» чужую сессию из админки (тот же `stop_requested_at`, что у игрока). */
export const adminStopSessionAtom = Api.mutation("admin.sessions.stop");
export const adminStopSessionArgs = (sessionId: string) =>
  ({ payload: { sessionId }, reactivityKeys: adminKeys }) as const;

/** «На обслуживание» / «Вернуть в работу». */
export const adminSetDrainingAtom = Api.mutation("admin.workers.setDraining");
export const adminSetDrainingArgs = (workerId: string, draining: boolean) =>
  ({ payload: { workerId, draining }, reactivityKeys: adminKeys }) as const;

/** Классы воркеров (блок «Классы» на вкладке «Воркеры»). */
export const adminClassesAtom = Api.query("admin.classes.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Новый класс самым слабым («Добавить класс»). */
export const adminCreateClassAtom = Api.mutation("admin.classes.create");
export const adminCreateClassArgs = (name: string) =>
  ({ payload: { name }, reactivityKeys: adminKeys }) as const;

export const adminRenameClassAtom = Api.mutation("admin.classes.rename");
export const adminRenameClassArgs = (id: string, name: string) =>
  ({ payload: { id, name }, reactivityKeys: adminKeys }) as const;

/** Поднять/опустить класс («вверх» — сильнее, «вниз» — слабее). */
export const adminMoveClassAtom = Api.mutation("admin.classes.move");
export const adminMoveClassArgs = (id: string, direction: "up" | "down") =>
  ({ payload: { id, direction }, reactivityKeys: adminKeys }) as const;

/** Удалить класс (запрет, если у него есть воркеры — `"inUse"`). */
export const adminDeleteClassAtom = Api.mutation("admin.classes.delete");
export const adminDeleteClassArgs = (id: string) =>
  ({ payload: { id }, reactivityKeys: adminKeys }) as const;

/** Назначить класс воркеру (выбор в карточке воркера; `null` — без класса). */
export const adminSetWorkerClassAtom = Api.mutation("admin.workers.setClass");
export const adminSetWorkerClassArgs = (
  workerId: string,
  classId: string | null,
) => ({ payload: { workerId, classId }, reactivityKeys: adminKeys }) as const;

/** Регионы серверов (карточка «Регионы» на вкладке «Серверы»). */
export const adminRegionsAtom = Api.query("admin.regions.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Новый регион («Добавить регион»); занятый код — `"codeTaken"`, не по шаблону — `"invalid"`. */
export const adminCreateRegionAtom = Api.mutation("admin.regions.create");
export const adminCreateRegionArgs = (code: string, name: string) =>
  ({ payload: { code, name }, reactivityKeys: adminKeys }) as const;

/** Переименовать регион и/или переставить его порядок (`position`). */
export const adminUpdateRegionAtom = Api.mutation("admin.regions.update");
export const adminUpdateRegionArgs = (
  id: string,
  name: string,
  position: number,
) => ({ payload: { id, name, position }, reactivityKeys: adminKeys }) as const;

/** Удалить регион (запрет, если у него есть серверы — `"notEmpty"`). */
export const adminDeleteRegionAtom = Api.mutation("admin.regions.delete");
export const adminDeleteRegionArgs = (id: string) =>
  ({ payload: { id }, reactivityKeys: adminKeys }) as const;

/**
 * Завести сервер и одноразовый код подключения («Добавить сервер»); занятый id — `"idTaken"`,
 * не по шаблону — `"invalid"`, региона уже нет — `"regionNotFound"`.
 */
export const adminCreateWorkerAtom = Api.mutation("admin.workers.create");
export const adminCreateWorkerArgs = (id: string, regionId: string) =>
  ({ payload: { id, regionId }, reactivityKeys: adminKeys }) as const;

/** Новый код подключения для уже заведённого сервера («Новый код подключения»). */
export const adminIssueWorkerCodeAtom = Api.mutation("admin.workers.issueCode");
export const adminIssueWorkerCodeArgs = (workerId: string) =>
  ({ payload: { workerId }, reactivityKeys: adminKeys }) as const;

/** Отозвать токен и код подключения сервера («Отозвать доступ»). */
export const adminRevokeWorkerAtom = Api.mutation("admin.workers.revoke");
export const adminRevokeWorkerArgs = (workerId: string) =>
  ({ payload: { workerId }, reactivityKeys: adminKeys }) as const;

/** Привязать сервер к региону (выбор региона в карточке сервера; `null` — без региона); нет сервера или региона — `false`. */
export const adminSetWorkerRegionAtom = Api.mutation("admin.workers.setRegion");
export const adminSetWorkerRegionArgs = (
  workerId: string,
  regionId: string | null,
) => ({ payload: { workerId, regionId }, reactivityKeys: adminKeys }) as const;

/** Игры библиотек серверов + служебные пакеты (вкладка «Игры», опрос раз в 5 с). */
export const adminGamesAtom = Api.query("admin.games.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Пометить игру к удалению с сервера `workerId` («Удалить» на вкладке «Игры»). */
export const adminDeleteGameAtom = Api.mutation("admin.games.delete");
export const adminDeleteGameArgs = (workerId: string, appId: number) =>
  ({ payload: { workerId, appId }, reactivityKeys: adminKeys }) as const;

/** Пометить версию общей библиотеки к удалению («Удалить» в группе «Общая библиотека»). */
export const adminDeleteSharedVersionAtom = Api.mutation(
  "admin.games.deleteShared",
);
export const adminDeleteSharedVersionArgs = (versionId: string) =>
  ({ payload: { versionId }, reactivityKeys: adminKeys }) as const;

/** Требования и замеры по моделям GPU одной игры (панель на вкладке «Игры»). */
export const adminGameRequirementsAtom = Atom.family((appId: number) =>
  Api.query(
    "admin.games.requirements",
    { appId },
    { reactivityKeys: adminKeys },
  ),
);

/** Сохранить требования игры или удалить строку (`requirements: null`). */
export const adminSetGameRequirementsAtom = Api.mutation(
  "admin.games.setRequirements",
);
export const adminSetGameRequirementsArgs = (
  appId: number,
  requirements: Requirements | null,
) => ({ payload: { appId, requirements }, reactivityKeys: adminKeys }) as const;

/** Открыть/закрыть свою сборку игрокам («Открыта игрокам», раздел «Свои сборки»). */
export const adminSetOwnGamePublishedAtom = Api.mutation(
  "admin.games.setPublished",
);
export const adminSetOwnGamePublishedArgs = (
  appId: number,
  published: boolean,
) => ({ payload: { appId, published }, reactivityKeys: adminKeys }) as const;

/** Завести игру «Из ящика» (скрытой, без версии); занятый `slug` — `"slugTaken"`. */
export const adminCreateOwnGameAtom = Api.mutation("admin.ownGames.create");
export const adminCreateOwnGameArgs = (name: string, slug: string) =>
  ({ payload: { name, slug }, reactivityKeys: adminKeys }) as const;

/** Карточка игры «Из ящика» целиком: название, описание, управление, источник, картинки. */
export const adminSaveOwnGameCardAtom = Api.mutation("admin.ownGames.saveCard");
export const adminSaveOwnGameCardArgs = (card: OwnGameCard) =>
  ({ payload: card, reactivityKeys: adminKeys }) as const;

/** Начать загрузку архива новой версии; части шлёт `ownGames/upload.ts` мимо RPC. */
export const adminStartOwnUploadAtom = Api.mutation(
  "admin.ownGames.startUpload",
);
export const adminStartOwnUploadArgs = (start: OwnUploadStart) =>
  ({ payload: start, reactivityKeys: adminKeys }) as const;

/** Закрыть загрузку: версия станет текущей после проверки хеша архива. */
export const adminCompleteOwnUploadAtom = Api.mutation(
  "admin.ownGames.completeUpload",
);
export const adminCompleteOwnUploadArgs = (versionId: string) =>
  ({ payload: { versionId }, reactivityKeys: adminKeys }) as const;

/** Отменить незаконченную загрузку: смена файла или команды в форме, «Отменить загрузку». */
export const adminCancelOwnUploadAtom = Api.mutation(
  "admin.ownGames.cancelUpload",
);
export const adminCancelOwnUploadArgs = (versionId: string) =>
  ({ payload: { versionId }, reactivityKeys: adminKeys }) as const;

/** Страница игры «Из ящика»: карточка, версии, копии; `"notFound"` — игры нет. */
export const adminOwnGameAtom = Atom.family((appId: number) =>
  Api.query("admin.ownGames.get", { appId }, { reactivityKeys: adminKeys }),
);

/** Какие части загрузки уже в S3 («Продолжить»); зовётся вручную, без ключей реактивности. */
export const adminOwnUploadStatusAtom = Api.mutation(
  "admin.ownGames.uploadStatus",
);

/** «Повторить» у копии с ошибкой: оркестратор разложит её заново. */
export const adminRetryOwnCopyAtom = Api.mutation("admin.ownGames.retryCopy");
export const adminRetryOwnCopyArgs = (copyId: string) =>
  ({ payload: { copyId }, reactivityKeys: adminKeys }) as const;

/** «Удалить игру»: снимает с публикации, копии и S3 убирает оркестратор. */
export const adminDeleteOwnGameAtom = Api.mutation("admin.ownGames.delete");
export const adminDeleteOwnGameArgs = (appId: number) =>
  ({ payload: { appId }, reactivityKeys: adminKeys }) as const;

/** Закрыть игру EGS игрокам («Не запускается в GameCrate») или снять пометку — `reason: null`. */
export const adminSetEgsBlockedAtom = Api.mutation("admin.games.setEgsBlocked");
export const adminSetEgsBlockedArgs = (appId: number, reason: string | null) =>
  ({ payload: { appId, reason }, reactivityKeys: adminKeys }) as const;

/** Активные и недавние задачи установки (вкладка «Установки»). */
export const adminInstallsAtom = Api.query("admin.installs.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Попросить отменить активную задачу установки («Отменить» на вкладке «Установки»). */
export const adminCancelInstallAtom = Api.mutation("admin.installs.cancel");
export const adminCancelInstallArgs = (jobId: string) =>
  ({ payload: { jobId }, reactivityKeys: adminKeys }) as const;

/** Пользователи (вкладка «Пользователи», опрос раз в 5 с). */
export const adminUsersAtom = Api.query("admin.users.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Сменить роль пользователя («Сделать админом» / «Сделать игроком»). */
export const adminSetRoleAtom = Api.mutation("admin.users.setRole");
export const adminSetRoleArgs = (userId: string, role: Role) =>
  ({ payload: { userId, role }, reactivityKeys: adminKeys }) as const;

export const adminSetBlockedAtom = Api.mutation("admin.users.setBlocked");
export const adminSetBlockedArgs = (userId: string, blocked: boolean) =>
  ({ payload: { userId, blocked }, reactivityKeys: adminKeys }) as const;

/** Попросить сбросить вход Steam в контейнере пользователя. */
export const adminResetSteamLoginAtom = Api.mutation(
  "admin.users.resetSteamLogin",
);
export const adminResetSteamLoginArgs = (userId: string) =>
  ({ payload: { userId }, reactivityKeys: adminKeys }) as const;

/** Отвязать аккаунт Epic Games пользователя («Сбросить Epic»). */
export const adminResetEpicAtom = Api.mutation("admin.users.resetEpic");
export const adminResetEpicArgs = (userId: string) =>
  ({ payload: { userId }, reactivityKeys: adminKeys }) as const;

export const adminTariffsAtom = Api.query("admin.tariffs.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Новый тариф («Добавить тариф»); занятое имя — `"duplicate"`. */
export const adminCreateTariffAtom = Api.mutation("admin.tariffs.create");
export const adminCreateTariffArgs = (input: TariffInput) =>
  ({ payload: { input }, reactivityKeys: adminKeys }) as const;

/** Изменить поля тарифа (кроме «по умолчанию»/«скрыт» — у них свои методы). */
export const adminUpdateTariffAtom = Api.mutation("admin.tariffs.update");
export const adminUpdateTariffArgs = (id: string, input: TariffInput) =>
  ({ payload: { id, input }, reactivityKeys: adminKeys }) as const;

/** «Сделать тарифом по умолчанию»; архивный тариф — `"archived"`. */
export const adminSetTariffDefaultAtom = Api.mutation(
  "admin.tariffs.setDefault",
);
export const adminSetTariffDefaultArgs = (id: string) =>
  ({ payload: { id }, reactivityKeys: adminKeys }) as const;

/** «Скрыть»/«Показать» тариф; тариф по умолчанию нельзя скрыть — `"isDefault"`. */
export const adminSetTariffArchivedAtom = Api.mutation(
  "admin.tariffs.setArchived",
);
export const adminSetTariffArchivedArgs = (id: string, archived: boolean) =>
  ({ payload: { id, archived }, reactivityKeys: adminKeys }) as const;

/** Пакеты часов (докупка сверх тарифа, пока только показ на странице-заглушке). */
export const adminHourPacksAtom = Api.query("admin.hourPacks.list", undefined, {
  reactivityKeys: adminKeys,
});

export const adminCreateHourPackAtom = Api.mutation("admin.hourPacks.create");
export const adminCreateHourPackArgs = (input: HourPackInput) =>
  ({ payload: { input }, reactivityKeys: adminKeys }) as const;

export const adminUpdateHourPackAtom = Api.mutation("admin.hourPacks.update");
export const adminUpdateHourPackArgs = (id: string, input: HourPackInput) =>
  ({ payload: { id, input }, reactivityKeys: adminKeys }) as const;

export const adminSetHourPackArchivedAtom = Api.mutation(
  "admin.hourPacks.setArchived",
);
export const adminSetHourPackArchivedArgs = (id: string, archived: boolean) =>
  ({ payload: { id, archived }, reactivityKeys: adminKeys }) as const;

/** Тариф, остаток минут и история выдач/начислений пользователя (карточка пользователя). */
export const adminUserPlanAtom = Atom.family((userId: string) =>
  Api.query("admin.users.plan", { userId }, { reactivityKeys: adminKeys }),
);

/** «Выдать тариф»; архивный тариф — `"archived"`, дата окончания в прошлом — `"badEnd"`. */
export const adminGrantTariffAtom = Api.mutation("admin.users.grantTariff");
export const adminGrantTariffArgs = (
  userId: string,
  tariffId: string,
  endsAt: string | null,
) =>
  ({
    payload: { userId, tariffId, endsAt },
    reactivityKeys: adminKeys,
  }) as const;

/** «Снять тариф»; нет действующей выдачи — `"none"`. */
export const adminRevokeTariffAtom = Api.mutation("admin.users.revokeTariff");
export const adminRevokeTariffArgs = (userId: string) =>
  ({ payload: { userId }, reactivityKeys: adminKeys }) as const;

/** «Начислить часы»: минуты с комментарием (докупка/компенсация). */
export const adminAddMinutesAtom = Api.mutation("admin.users.addMinutes");
export const adminAddMinutesArgs = (
  userId: string,
  minutes: number,
  comment: string,
) =>
  ({
    payload: { userId, minutes, comment },
    reactivityKeys: adminKeys,
  }) as const;

/** Данные блока «Облако Selectel» целиком (вкладка «Серверы», опрос раз в 5 с). */
export const adminCloudAtom = Api.query("admin.cloud.get", undefined, {
  reactivityKeys: adminKeys,
});

/**
 * Удалённые облачные серверы (блок «Архив» на вкладке «Серверы»). Без опроса: читается,
 * только пока блок раскрыт, и история меняется редко.
 */
export const adminCloudArchiveAtom = Api.query(
  "admin.cloud.archive",
  undefined,
  {
    reactivityKeys: adminKeys,
  },
);

/**
 * Сохранить настройки автомасштабирования; класс/регион не найден — `"classNotFound"`/
 * `"regionNotFound"`, максимум больше квоты IP − 1 — `"maxAboveQuota"`.
 */
export const adminUpdateCloudSettingsAtom = Api.mutation("admin.cloud.update");
export const adminUpdateCloudSettingsArgs = (settings: CloudSettings) =>
  ({ payload: settings, reactivityKeys: adminKeys }) as const;

/** «Добавить сервер сейчас»; уже максимум живых серверов — `"atMax"`. */
export const adminAddCloudServerAtom = Api.mutation("admin.cloud.addServer");
export const adminAddCloudServerArgs = {
  payload: undefined,
  reactivityKeys: adminKeys,
} as const;

/** «Удалить сейчас» (помечает `deleteRequestedAt`, сам сервис освобождает/удаляет позже). */
export const adminDeleteCloudServerAtom = Api.mutation(
  "admin.cloud.deleteServer",
);
export const adminDeleteCloudServerArgs = (id: string) =>
  ({ payload: { id }, reactivityKeys: adminKeys }) as const;

/** Включён ли магазин Epic Games Store целиком (карточка «Epic Games Store» в настройках). */
export const adminEgsAtom = Api.query("admin.egs.get", undefined, {
  reactivityKeys: adminKeys,
});

/** Включить/выключить магазин Epic Games Store; уже привязанные аккаунты не трогает. */
export const adminUpdateEgsAtom = Api.mutation("admin.egs.update");
export const adminUpdateEgsArgs = (settings: EgsSettings) =>
  ({ payload: settings, reactivityKeys: adminKeys }) as const;
/**
 * Страница строк лога. Мутация, а не реактивный запрос: вызывается императивно
 * (`mode: "promiseExit"`), страницы копятся в состоянии `LogsTab.tsx`, `reactivityKeys` не нужны.
 */
export const adminLogsListAtom = Api.mutation("admin.logs.list");
