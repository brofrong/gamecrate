// Effect RPC-клиент по WebSocket на `/rpc` (NDJSON, как на сервере) и атомы для React.
import {
  AppRpcs,
  type CloudSettings,
  type EgsSettings,
  type HourPackInput,
  type Requirements,
  type Role,
  type StreamSettings,
  type TariffInput,
} from "@cg/rpc";
import { BrowserSocket } from "@effect/platform-browser";
import { Cause, Effect, Layer, Option, Stream } from "effect";
import { AsyncResult, Atom, AtomRpc } from "effect/reactivity";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { retryStreamUnless } from "@/lib/retryStream";

/** `ws(s)://<тот же хост>/rpc`: cookie сессии уходит с апгрейдом сам (same origin). */
const rpcUrl = () => {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/rpc`;
};

export class Api extends AtomRpc.Service<Api>()("@cg/web/Api", {
  group: AppRpcs,
  protocol: (_get) =>
    RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
      Layer.provide(BrowserSocket.layerWebSocket(rpcUrl())),
      Layer.provide(RpcSerialization.layerNdjson),
    ),
}) {}

/** Ключ реактивности библиотеки: `library.refresh` после успеха перезапрашивает `library.list`. */
const libraryKeys = ["library"] as const;

/** Пользователь сессии; `Unauthorized` — не вошёл. */
export const meAtom = Api.query("auth.me", undefined);

/** Какие способы входа включены на сервере — доступно без сессии. */
export const providersAtom = Api.query("auth.providers", undefined);

/** Библиотека из БД (сервер сам синхронизирует её при первом обращении). */
export const libraryAtom = Api.query("library.list", undefined, {
  reactivityKeys: libraryKeys,
});

/** Синхронизировать библиотеку со Steam сейчас. */
export const refreshLibraryAtom = Api.mutation("library.refresh");
export const refreshLibraryArgs = {
  payload: undefined,
  reactivityKeys: libraryKeys,
} as const;

/** Блок «Запускал недавно» на главной `/app`. */
export const recentAtom = Api.query("library.recent", undefined, {
  reactivityKeys: libraryKeys,
});

/** Блок «В тренде» на главной `/app`: сейчас и за неделю. */
export const trendingAtom = Api.query("library.trending", undefined);

/** Сводка времени за месяц (`"YYYY-MM"`) для страницы «Время». */
export const timeSummaryAtom = Atom.family((month: string) =>
  Api.query("time.summary", { month }),
);

/** Страница игры `/app/game/<appId>` (`library.game`); обновляется вместе с библиотекой. */
export const gameAtom = Atom.family((appId: number) =>
  Api.query("library.game", { appId }, { reactivityKeys: libraryKeys }),
);

/** Проверка доступа к `admin.*` (только роль admin). */
export const adminPingAtom = Api.query("admin.ping", undefined);

/** Ключ реактивности сессий: `session.start` перезапрашивает `account.plan` (минуты могли измениться). */
const sessionKeys = ["session"] as const;

/**
 * Активная сессия пользователя (не `ended`/`failed`) или `null` — живой поток
 * `session.watchActive`: сервер сам присылает новое значение при каждом изменении
 * (сессия началась на другом устройстве/вкладке, сменила состояние, закончилась) —
 * без ручных перезапросов атома. `Unauthorized` (гость или истёкшая сессия) не
 * повторяется — сразу `Failure`; любая другая причина сбоя, включая обрыв сокета,
 * временный сбой сервера, и `Interrupt`/defect (сервер шлёт `Exit` при штатном
 * деплое/перезапуске — `retryStreamUnless`, `lib/retryStream.ts`) — переподписка
 * через 3 с. `keepAlive`: подписка держится, даже когда карточку сессии никто не
 * рисует (её компонент размонтирован), чтобы `QueueWatcher` в `__root.tsx` не терял
 * обновления сессии, запущенной на другом устройстве.
 */
export const activeSessionAtom = Atom.keepAlive(
  Api.runtime.atom(
    retryStreamUnless(
      () =>
        Stream.unwrap(
          Api.use((client) =>
            Effect.succeed(client("session.watchActive", undefined)),
          ),
        ),
      (error) => error._tag === "Unauthorized",
    ),
  ),
);

/**
 * Тариф, остаток минут и каталог тарифов/пакетов часов текущего игрока (карточка
 * `/app`, страница тарифов `/app/plans`, спека §2/§7). Ключ реактивности `session` —
 * после `session.start` (и остановки) остаток минут мог измениться.
 */
export const accountPlanAtom = Api.query("account.plan", undefined, {
  reactivityKeys: sessionKeys,
});

/** Запустить игру (или получить уже активную сессию). */
export const startSessionAtom = Api.mutation("session.start");
export const startSessionArgs = (appId: number) =>
  ({ payload: { appId }, reactivityKeys: sessionKeys }) as const;

/**
 * Поток `session.watch`: последнее представление сессии. Пока поток идёт — `Success`
 * с `waiting`; после терминального состояния поток завершается — `Success` без `waiting`.
 * Обрыв сокета — `Failure` (с прошлым значением): переподписка — `useAtomRefresh`.
 * Атом не keepAlive: ушли со страницы — подписка отменяется.
 */
export const sessionWatchAtom = Atom.family((sessionId: string) =>
  Api.runtime.atom(
    Stream.unwrap(
      Api.use((client) =>
        Effect.succeed(client("session.watch", { sessionId })),
      ),
    ),
  ),
);

/**
 * «Поделиться» владельца (спека «Ссылка на сессию» §7): поток `share.watch` — ссылка, гости
 * и `pending`; сервер шлёт новое значение при каждом изменении и раз в 5 с. Обрыв сокета и
 * перезапуск сервера — переподписка через 3 с (`retryStreamUnless`, как `activeSessionAtom`);
 * `SessionNotFound` (сессия кончилась) и `Unauthorized` — без повтора. Не keepAlive: ушли со
 * страницы сессии — подписка отменяется.
 */
export const shareWatchAtom = Atom.family((sessionId: string) =>
  Api.runtime.atom(
    retryStreamUnless(
      () =>
        Stream.unwrap(
          Api.use((client) =>
            Effect.succeed(client("share.watch", { sessionId })),
          ),
        ),
      (error) =>
        error._tag === "SessionNotFound" || error._tag === "Unauthorized",
    ),
  ),
);

/** Завести ссылку (первое «Скопировать ссылку»). */
export const shareCreateAtom = Api.mutation("share.create");

/**
 * Права гостя: геймпад, клавиатура (может быть у нескольких гостей сразу)
 * и/или мышь (не больше одного гостя — забирает её у прежнего держателя).
 */
export const shareSetGuestAtom = Api.mutation("share.setGuest");

/** Выгнать гостя (✕ в строке). */
export const shareKickAtom = Api.mutation("share.kick");

/** «Вернуть себе» — только мышь у всех гостей; клавиатуру гостей не трогает. */
export const shareTakeBackAtom = Api.mutation("share.takeBackInput");

/** Heartbeat страницы сессии (`inputAgeMs` — мс с последнего ввода). */
export const heartbeatAtom = Api.mutation("session.heartbeat");

/** Попросить остановить сессию («Выйти из игры»). */
export const stopSessionAtom = Api.mutation("session.stop");

/** Завести новую попытку входа в Steam по QR (отменяет прежнюю активную). */
export const startSteamLoginAtom = Api.mutation("steamLogin.start");

/** Текущее состояние попытки входа в Steam по QR — опрашивается вручную, не атомом-запросом. */
export const steamLoginStatusAtom = Api.mutation("steamLogin.status");

/** Ключ реактивности аккаунта Epic Games: отвязка/обновление библиотеки обновляют `epic.status`. */
const epicKeys = ["epic"] as const;

/** Включён ли магазин Epic Games и привязанный аккаунт игрока (строка «Epic Games» в профиле). */
export const epicStatusAtom = Api.query("epic.status", undefined, {
  reactivityKeys: epicKeys,
});

/** Завести попытку привязки аккаунта Epic (device code). */
export const startEpicLoginAtom = Api.mutation("epic.linkStart");

/** Текущее состояние попытки привязки Epic — опрашивается вручную, не атомом-запросом. */
export const epicLoginStatusAtom = Api.mutation("epic.linkStatus");

/** Отменить попытку привязки Epic (диалог закрыли, пока код ещё не подтверждён). */
export const cancelEpicLoginAtom = Api.mutation("epic.linkCancel");

/** Отвязать аккаунт Epic («Отключить» в профиле). */
export const unlinkEpicAtom = Api.mutation("epic.unlink");
export const unlinkEpicArgs = {
  payload: undefined,
  reactivityKeys: epicKeys,
} as const;

/** Синхронизировать библиотеку Epic сейчас («Обновить библиотеку» в профиле). */
export const refreshEpicAtom = Api.mutation("epic.refresh");
export const refreshEpicArgs = {
  payload: undefined,
  reactivityKeys: [...epicKeys, ...libraryKeys],
} as const;

/** Ключ реактивности настроек сессий в админке. */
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

/** «Остановить» чужую сессию из админки (тот же `stop_requested_at`, что у игрока). */
export const adminStopSessionAtom = Api.mutation("admin.sessions.stop");
export const adminStopSessionArgs = (sessionId: string) =>
  ({ payload: { sessionId }, reactivityKeys: adminKeys }) as const;

/** «На обслуживание» / «Вернуть в работу». */
export const adminSetDrainingAtom = Api.mutation("admin.workers.setDraining");
export const adminSetDrainingArgs = (workerId: string, draining: boolean) =>
  ({ payload: { workerId, draining }, reactivityKeys: adminKeys }) as const;

/** Классы воркеров (блок «Классы» на вкладке «Воркеры», спека §5.1). */
export const adminClassesAtom = Api.query("admin.classes.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Новый класс самым слабым («Добавить класс»). */
export const adminCreateClassAtom = Api.mutation("admin.classes.create");
export const adminCreateClassArgs = (name: string) =>
  ({ payload: { name }, reactivityKeys: adminKeys }) as const;

/** Переименовать класс. */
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

/** Регионы серверов (спека §6), карточка «Регионы» на вкладке «Серверы». */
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

/** Требования и замеры по моделям GPU одной игры (панель на вкладке «Игры», спека §5.2). */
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

/** Закрыть игру EGS игрокам («Не запускается в GameCrate») или снять пометку — `reason: null`. */
export const adminSetEgsBlockedAtom = Api.mutation("admin.games.setEgsBlocked");
export const adminSetEgsBlockedArgs = (appId: number, reason: string | null) =>
  ({ payload: { appId, reason }, reactivityKeys: adminKeys }) as const;

/** Активные и недавние задачи установки (вкладка «Установки»). */
export const adminInstallsAtom = Api.query("admin.installs.list", undefined, {
  reactivityKeys: adminKeys,
});

/** Ключ реактивности настроек стрима: `save` перезапрашивает `get` следующей сессией. */
const streamSettingsKeys = ["streamSettings"] as const;

/** Настройки стрима из аккаунта (качество, битрейт, разрешение, отладка, спека §4). */
export const streamSettingsAtom = Api.query("streamSettings.get", undefined, {
  reactivityKeys: streamSettingsKeys,
});

/** Сохранить настройки стрима (меню сессии, с debounce — `useStreamSettings`). */
export const saveStreamSettingsAtom = Api.mutation("streamSettings.save");
export const saveStreamSettingsArgs = (settings: StreamSettings) =>
  ({ payload: settings, reactivityKeys: streamSettingsKeys }) as const;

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

/** Заблокировать/разблокировать пользователя. */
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

/** Тарифы (вкладка «Тарифы», спека §1/§8). */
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

/** Новый пакет часов («Добавить пакет»). */
export const adminCreateHourPackAtom = Api.mutation("admin.hourPacks.create");
export const adminCreateHourPackArgs = (input: HourPackInput) =>
  ({ payload: { input }, reactivityKeys: adminKeys }) as const;

/** Изменить поля пакета часов. */
export const adminUpdateHourPackAtom = Api.mutation("admin.hourPacks.update");
export const adminUpdateHourPackArgs = (id: string, input: HourPackInput) =>
  ({ payload: { id, input }, reactivityKeys: adminKeys }) as const;

/** «Скрыть»/«Показать» пакет часов. */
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
 * Страница строк лога вкладки «Логи» — вызывается императивно (`useAtomSet(…,
 * { mode: "promiseExit" })`), а не как реактивный запрос: страницы копятся в
 * состоянии самой вкладки (`LogsTab.tsx`), `reactivityKeys` ей не нужны.
 */
export const adminLogsListAtom = Api.mutation("admin.logs.list");

/** `_tag` типизированной ошибки RPC (`Unauthorized`, `Forbidden`, `SteamUnavailable`, `RpcClientError`…). */
export const errorTag = (cause: Cause.Cause<{ readonly _tag: string }>) =>
  Option.getOrUndefined(
    Option.map(Cause.findErrorOption(cause), (error) => error._tag),
  );

/** `_tag` ошибки неуспешного `AsyncResult`, иначе `undefined`. */
export const resultErrorTag = <A, E extends { readonly _tag: string }>(
  result: AsyncResult.AsyncResult<A, E>,
) => (AsyncResult.isFailure(result) ? errorTag(result.cause) : undefined);
