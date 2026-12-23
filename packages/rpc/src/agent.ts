// Протокол агента воркера ↔ оркестратор: только оркестратор на `GET /agent`
// (Bearer — токен сервера); в `AppRpcs` не входит, браузерный API его не обслуживает.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { SteamCollection } from "./library";
import { gameEnds } from "./literals";
import { AgentLogBatch } from "./logs";
import {
  OwnArchiveFormat,
  OwnGameCommand,
  OwnGamePackage,
  OwnGameSlug,
  OwnGameVersion,
} from "./ownGames";
import {
  InstallStage,
  SessionStage,
  SessionWindow,
  SessionWindowId,
} from "./session";
import { StreamAccessEntry } from "./streamAccess";
import { GameFrames } from "./streamHealth";

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * Сессия, уже идущая на воркере при подключении агента. `streamUrl` — внутренний
 * адрес Selkies в сети `cg-sessions`.
 */
export const RunningSession = Schema.Struct({
  sessionId: Schema.String,
  slot: NonNegativeInt,
  streamUrl: Schema.String,
  gameRunning: Schema.Boolean,
});
export type RunningSession = typeof RunningSession.Type;

/** Порт веб-сервера Selkies в контейнере сессии. */
export const selkiesPort = 8080;

/** Единственный допустимый внутренний адрес Selkies сессии в сети `cg-sessions`. */
export const sessionStreamUrl = (sessionId: string) =>
  `http://cg-session-${sessionId}:${selkiesPort}`;

/**
 * Строгая сверка с `sessionStreamUrl`: другой адрес оркестратор не пишет, а api не
 * проксирует — иначе подделанный отчёт агента превратил бы прокси стрима в SSRF.
 */
export const isSessionStreamUrl = (
  sessionId: string,
  streamUrl: string,
): boolean => {
  try {
    const url = new URL(streamUrl);
    const expected = new URL(sessionStreamUrl(sessionId));
    return (
      url.protocol === "http:" &&
      url.hostname === expected.hostname &&
      url.port === String(selkiesPort) &&
      url.username === "" &&
      url.password === "" &&
      url.pathname === "/" &&
      url.search === "" &&
      url.hash === ""
    );
  } catch {
    return false;
  }
};

/** Роли агента: `worker` — сессии, `gamestore` — установка игр в общую библиотеку. */
export const AgentRoles = Schema.Array(
  Schema.Literals(["worker", "gamestore"]),
);
export type AgentRoles = typeof AgentRoles.Type;

const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * Железо воркера, снимается агентом при подключении. `disks` — физические диски и
 * RAID (без `loop*`/`ram*`/`zram*`/`dm-*`); `members` — диски-члены RAID, у прочих пусто.
 */
export const WorkerHardware = Schema.Struct({
  cpuModel: Schema.String,
  cpuCores: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  cpuThreads: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  memoryBytes: NonNegativeNumber,
  gpus: Schema.Array(
    Schema.Struct({ name: Schema.String, memoryBytes: NonNegativeNumber }),
  ),
  disks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      kind: Schema.Literals(["nvme", "ssd", "hdd", "raid"]),
      sizeBytes: NonNegativeNumber,
      raidLevel: Schema.NullOr(Schema.String),
      members: Schema.Array(Schema.String),
    }),
  ),
});
export type WorkerHardware = typeof WorkerHardware.Type;

/**
 * Версии воркера, снимаются агентом при подключении. `driver` — драйвер NVIDIA,
 * `null` — нет GPU или `nvidia-smi`; `steamClientBuiltAt` — mtime `STEAM_CLIENT_DIR`
 * (ISO), `null` — каталог недоступен; `agentVersion` — `CG_VERSION` (тег релиза или
 * `dev`). `egs: true` — агент умеет Epic Games Store через Legendary; без поля
 * (старый агент) он принял бы игру EGS за Steam, поэтому сессий и установок EGS не получает.
 * Поля `optional`: старый оркестратор лишнее поле не читает.
 */
export const WorkerVersions = Schema.Struct({
  agentCommit: Schema.String,
  sessionImage: Schema.String,
  driver: Schema.NullOr(Schema.String),
  steamClientBuiltAt: Schema.NullOr(Schema.String),
  agentVersion: Schema.optional(Schema.String),
  egs: Schema.optional(Schema.Boolean),
});
export type WorkerVersions = typeof WorkerVersions.Type;

/**
 * Приложение общей библиотеки (`gamestore`) — по одному на `appmanifest_<id>.acf`,
 * включая Proton и Steam Linux Runtime. `sizeBytes` — `SizeOnDisk` манифеста (нет — 0).
 */
export const LibraryApp = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  sizeBytes: NonNegativeNumber,
});
export type LibraryApp = typeof LibraryApp.Type;

/**
 * Загрузка воркера раз в ~5 с; оркестратор хранит только последний снимок. GPU-поля и
 * `filesystems` пусты/`null`, если замер не удался. `library` — только у `gamestore`.
 * `ownGames` — установленные пакеты своих игр (планировщик сверяет со
 * `StartSession.ownGame`); нет поля — агент своих игр не умеет.
 */
export const WorkerStats = Schema.Struct({
  cpuPercent: Schema.Number,
  memory: Schema.Struct({
    totalBytes: NonNegativeNumber,
    usedBytes: NonNegativeNumber,
    cacheBytes: NonNegativeNumber,
  }),
  gpus: Schema.Array(
    Schema.Struct({
      utilPercent: Schema.NullOr(Schema.Number),
      encoderPercent: Schema.NullOr(Schema.Number),
      temperatureC: Schema.NullOr(Schema.Number),
      memoryUsedBytes: Schema.NullOr(NonNegativeNumber),
      memoryTotalBytes: Schema.NullOr(NonNegativeNumber),
    }),
  ),
  filesystems: Schema.Array(
    Schema.Struct({
      purposes: Schema.Array(
        Schema.Literals(["scratch", "steamClient", "library", "sharedLibrary"]),
      ),
      totalBytes: NonNegativeNumber,
      usedBytes: NonNegativeNumber,
      freeBytes: NonNegativeNumber,
    }),
  ),
  uptimeSeconds: NonNegativeNumber,
  library: Schema.optional(Schema.Array(LibraryApp)),
  ownGames: Schema.optional(Schema.Array(OwnGamePackage)),
});
export type WorkerStats = typeof WorkerStats.Type;

/** Агент принимает `PlaceOwnGame`/`GrantOwnGameSpace`/`RemoveOwnGame`; другим они не уходят. */
export const OWN_GAMES_CAPABILITY = "own-games-place";

/** Агент отвечает на `SessionWindows`; другим команда не уходит. */
export const WINDOWS_CAPABILITY = "session-windows";

/** Агент принимает `ForgetProfile`; другим команда не уходит. */
export const FORGET_PROFILE_CAPABILITY = "forget-profile";

/**
 * Подключение агента. Слот `i` — UDP-порт `udpPortBase + i`. `installs` — id задач
 * установки с живыми контейнерами (как `running` для сессий).
 *
 * `token` — токен сервера `cgw_…` (тот же, что в Bearer апгрейда): оркестратор
 * сверяет, что он принадлежит именно `workerId`, иначе `AgentUnauthorized` — апгрейд
 * пускает любой действующий токен, а `workerId` приходит уже в сообщении.
 *
 * `capabilities`: `"logs"` — шлёт `agent.logs`, `"stream-access"` — принимает
 * `SetStreamAccess`, `OWN_GAMES_CAPABILITY` — раскладывает пакеты «Из ящика»; команды
 * со способностью уходят только такому агенту.
 *
 * `sharedLibrary` — сервер общего режима: `ready` — хранилище смонтировано и маркер на месте,
 * `unavailable` — нет. Нет поля — сервер без общей библиотеки (или старый агент); команды
 * общей библиотеки уходят только агенту с `ready`.
 */
export const AgentConnect = Schema.Struct({
  token: Schema.RedactedFromValue(Schema.String),
  workerId: Schema.String,
  publicIp: Schema.String,
  slots: NonNegativeInt,
  udpPortBase: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 65535 }),
  ),
  running: Schema.Array(RunningSession),
  roles: AgentRoles,
  installs: Schema.Array(Schema.String),
  hardware: Schema.optional(WorkerHardware),
  versions: Schema.optional(WorkerVersions),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  sharedLibrary: Schema.optional(Schema.Literals(["ready", "unavailable"])),
});
export type AgentConnect = typeof AgentConnect.Type;

/** Объект профиля в `profiles`, из которого агент собирает дом сессии/установки. */
export const ProfileRef = Schema.Struct({
  version: Schema.Int,
  objectKey: Schema.String,
});
export type ProfileRef = typeof ProfileRef.Type;

/**
 * Вход Steam (из QR-входа на сайте), который агент вписывает в дом контейнера перед
 * запуском. `Redacted` не пускает секреты в лог, БД и браузер, но агенту по WebSocket
 * они уходят. `RedactedFromValue`, а не `Schema.Redacted`: тот не декодируется из
 * простого JSON-значения с провода.
 *
 * `putAt` — момент, когда оркестратор положил вход (ISO 8601, мс); агент возвращает его
 * в `ProfileCommit.steamLoginPutAt`, чтобы конец сессии не снял вход, положенный заново.
 */
export const SteamLoginSeed = Schema.Struct({
  accountName: Schema.RedactedFromValue(Schema.String),
  steamId: Schema.String,
  refreshToken: Schema.RedactedFromValue(Schema.String),
  putAt: Schema.optional(Schema.String),
});
export type SteamLoginSeed = typeof SteamLoginSeed.Type;

/**
 * Запуск игры EGS: `appName` — `egs.app_name` каталога, `exchangeCode` — одноразовый
 * код входа Legendary аккаунтом игрока (`Redacted`, как `SteamLoginSeed`);
 * `accountId`/`displayName` — аккаунт входа, для журналов и экрана сессии.
 */
export const EgsLaunch = Schema.Struct({
  appName: Schema.String,
  exchangeCode: Schema.RedactedFromValue(Schema.String),
  accountId: Schema.String,
  displayName: Schema.String,
});
export type EgsLaunch = typeof EgsLaunch.Type;

/**
 * Установка игры EGS в общую библиотеку; `update` — обновить установленную, а не ставить с нуля.
 */
export const EgsInstall = Schema.Struct({
  appName: Schema.String,
  exchangeCode: Schema.RedactedFromValue(Schema.String),
  update: Schema.Boolean,
});
export type EgsInstall = typeof EgsInstall.Type;

/**
 * Шаблон префикса в общей библиотеке; `protonBuild` — сборка Proton, на которой он собран:
 * при другой сборке на сервере шаблон не годится и префикс создаёт Steam.
 */
export const SharedPrefix = Schema.Struct({
  path: Schema.String,
  protonBuild: Schema.String,
});
export type SharedPrefix = typeof SharedPrefix.Type;

/**
 * Нижние слои сессии из общей библиотеки (пути от корня хранилища): `version` — папка
 * `steamapps` версии игры, `runtimes` — папки рантаймов, которых нет в образе. Версию
 * выбирает оркестратор, агент сам не ищет.
 */
export const SharedMount = Schema.Struct({
  version: Schema.String,
  prefix: Schema.optional(SharedPrefix),
  runtimes: Schema.Array(Schema.String),
});
export type SharedMount = typeof SharedMount.Type;

/** Рантайм Steam, который установка докачала и опубликовала в `runtimes/`. */
export const SharedRuntime = Schema.Struct({
  appId: Schema.Int,
  buildId: Schema.String,
  path: Schema.String,
  sizeBytes: NonNegativeNumber,
});
export type SharedRuntime = typeof SharedRuntime.Type;

/** Куда кладётся пакет «Из ящика»: `GAMES_DIR` сервера или `own-games/` общей библиотеки. */
export const OwnGameTarget = Schema.Literals(["local", "shared"]);
export type OwnGameTarget = typeof OwnGameTarget.Type;

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

/**
 * Команда оркестратора агенту. `steamLogin: null` — посеять нечего.
 * `InstallGame.steamLoginTimeoutSeconds` — ожидание ответа Steam на попытку входа
 * (отсчёт с самой попытки, а не с начала журнала: клиент начинает её не сразу) до
 * `InstallFailed` «Войдите в Steam».
 * `StartSession.display` — 1280×720/1920×1080/2560×1440 из настроек стрима пользователя
 * (`displaySizeOf`), нет поля — 1920×1080; читается только при старте контейнера.
 * `steamLoginResetAt` — ISO-момент сброса входа Steam админом: агент стирает вход из
 * восстановленного дома (`ConnectCache` в `local.vdf`, `loginusers.vdf`, `Accounts` в
 * `config.vdf`, `AutoLoginUser`/`RememberPassword` в `registry.vdf`; сохранения не
 * трогает) до посева `steamLogin`.
 * `ownGame` — `appId` своя игра, запускать пакет `<slug>/<version>`; `egs` — игра EGS
 * через Legendary.
 * `maxBitrateMbps` — потолок битрейта Selkies (Мбит/с) из тарифа; нет поля — 40.
 * `OpenTunnel` — WebSocket `/agent/tunnel/<tunnelId>` со своим Bearer-токеном, по нему
 * одно соединение с Selkies сессии (протокол — `tunnel.ts`).
 * `FlushLogs` — дослать буфер логов и подтвердить (`agent.logs` с `flushed: flushId`)
 * перед удалением облачного сервера.
 * `streamToken` — токен владельца для Selkies в secure mode; таблицу гостей агент
 * получает позже через `SetStreamAccess`. Нет поля — старый оркестратор: сессия без
 * токенов, доступ публичный.
 * `SetStreamAccess` — вся таблица токенов сессии (не дельта); `version` монотонна,
 * агент отбрасывает версию старше применённой (две команды в полёте).
 * `StartSession.shared` — играть с общей библиотеки; `InstallGame.shared` — после скачивания
 * опубликовать в хранилище, `runtimes` — рантаймы, которые там уже есть (нижние слои
 * установки). `PublishInstall` — место под копию выделено, можно копировать.
 * `SweepSharedLibrary` — убрать из хранилища всё, чего нет в `keep*` (в `trash/`).
 * `PlaceOwnGame` — скачать пакет «Из ящика» по подписанной ссылке, сверить размер и
 * SHA-256, разложить в `<slug>/<version>`; `GrantOwnGameSpace` — место в общей библиотеке
 * под копию выделено. Итоги — отчёты `OwnGame*` по `copyId`.
 * `SessionWindows` — список окон сессии, с `focus` — сначала вывести это окно вперёд; ответ —
 * одноимённый отчёт с тем же `requestId`.
 * `ForgetProfile` — игрок удалил аккаунт: стереть копии его профиля с диска. Без отчёта,
 * повтор безвреден.
 */
export const AgentCommand = Schema.Union([
  Schema.TaggedStruct("StartSession", {
    sessionId: Schema.String,
    userId: Schema.String,
    appId: Schema.Int,
    slot: NonNegativeInt,
    udpPort: Schema.Int,
    profile: Schema.NullOr(ProfileRef),
    steamLogin: Schema.NullOr(SteamLoginSeed),
    display: Schema.optional(
      Schema.Struct({ width: Schema.Int, height: Schema.Int }),
    ),
    steamLoginResetAt: Schema.optional(Schema.String),
    ownGame: Schema.optional(OwnGamePackage),
    maxBitrateMbps: Schema.optional(Schema.Int),
    egs: Schema.optional(EgsLaunch),
    streamToken: Schema.optional(Schema.RedactedFromValue(Schema.String)),
    shared: Schema.optional(SharedMount),
  }),
  Schema.TaggedStruct("StopSession", { sessionId: Schema.String }),
  Schema.TaggedStruct("InstallGame", {
    jobId: Schema.String,
    appId: Schema.Int,
    userId: Schema.String,
    profile: Schema.NullOr(ProfileRef),
    steamLogin: Schema.NullOr(SteamLoginSeed),
    steamLoginTimeoutSeconds: Schema.Int,
    steamLoginResetAt: Schema.optional(Schema.String),
    egs: Schema.optional(EgsInstall),
    shared: Schema.optional(
      Schema.Struct({ runtimes: Schema.Array(Schema.String) }),
    ),
  }),
  Schema.TaggedStruct("CancelInstall", { jobId: Schema.String }),
  Schema.TaggedStruct("DeleteGame", { appId: Schema.Int }),
  Schema.TaggedStruct("OpenTunnel", {
    tunnelId: Schema.String,
    sessionId: Schema.String,
  }),
  Schema.TaggedStruct("FlushLogs", { flushId: Schema.String }),
  Schema.TaggedStruct("SetStreamAccess", {
    sessionId: Schema.String,
    version: NonNegativeInt,
    tokens: Schema.Array(StreamAccessEntry),
  }),
  Schema.TaggedStruct("PublishInstall", { jobId: Schema.String }),
  Schema.TaggedStruct("DeleteSharedVersion", {
    versionId: Schema.String,
    path: Schema.String,
  }),
  Schema.TaggedStruct("SweepSharedLibrary", {
    keepVersions: Schema.Array(Schema.String),
    keepRuntimes: Schema.Array(Schema.String),
    keepStaging: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("PlaceOwnGame", {
    copyId: Schema.String,
    slug: OwnGameSlug,
    version: OwnGameVersion,
    url: Schema.RedactedFromValue(Schema.String),
    sizeBytes: NonNegativeNumber,
    sha256: Sha256Hex,
    format: OwnArchiveFormat,
    command: OwnGameCommand,
    target: OwnGameTarget,
  }),
  Schema.TaggedStruct("GrantOwnGameSpace", { copyId: Schema.String }),
  Schema.TaggedStruct("RemoveOwnGame", {
    copyId: Schema.String,
    slug: OwnGameSlug,
    version: OwnGameVersion,
    target: OwnGameTarget,
  }),
  Schema.TaggedStruct("SessionWindows", {
    requestId: Schema.String,
    sessionId: Schema.String,
    focus: Schema.optional(SessionWindowId),
  }),
  Schema.TaggedStruct("ForgetProfile", { userId: Schema.String }),
]);
export type AgentCommand = typeof AgentCommand.Type;

/**
 * Причина `InstallFailed`: нет профиля и посеянного входа или Steam не вошёл за
 * `steamLoginTimeoutSeconds`. Владелец задачи видит её как есть.
 */
export const steamLoginRequiredReason = "Войдите в Steam";

/** Причина `InstallFailed`: Legendary не вошёл по `exchangeCode` (истёк или отозван). */
export const epicInstallLoginReason =
  "Не удалось войти в Epic Games — подключите Epic заново";

/**
 * Источник пиковой VRAM: `process` — сумма процессов GPU контейнера (по host PID);
 * `gpu_total` — занятая на карте минус занятая до старта игры (запасной путь).
 */
export const VramSource = Schema.Literals(["process", "gpu_total"]);
export type VramSource = typeof VramSource.Type;

/**
 * `quit` — выход с кодом 0, `error` — с ненулевым, `crash` — сигнал или пропажа
 * контейнера, `stopped` — сессию остановили раньше, `unknown` — код не узнать.
 * `stopped` агент не шлёт.
 */
export const GameEnd = Schema.Literals(gameEnds);
export type GameEnd = typeof GameEnd.Type;

/**
 * `epicLogin` — `cg-egs-launch` не вошёл в Epic кодом обмена (выход с кодом 3).
 * Отдельное поле, а не значение `GameEnd`: старый оркестратор не декодировал бы
 * отчёт с неизвестным `end`, а лишнее необязательное поле пропускает.
 */
export const GameEndReason = Schema.Literals(["epicLogin"]);
export type GameEndReason = typeof GameEndReason.Type;

/** `failReason` сессии при `GameEndReason` `epicLogin`; игрок видит как есть. */
export const epicSessionLoginReason =
  "Не удалось войти в Epic Games. Попробуйте запустить игру ещё раз; если не поможет — заново привяжите Epic в профиле.";

/** Причина `Failed`, когда контейнер сессии пропал; такой сессии пишется `game_end = crash`. */
export const containerGoneReason = "Игровой сервер неожиданно остановился";

/**
 * Отчёт агента. `Stopped.cloudSynced` — Steam Cloud успел синхронизироваться,
 * `profileSaved` — профиль выгружен и принят.
 *
 * `StreamReady.protected` — Selkies в secure mode со `streamToken`; нет поля — доступ по
 * URL. `sharedKeyboard` — у образа метка `ru.gamecrate.selkies.shared-keyboard`: Selkies
 * понимает `kb_control` и пускает к клавиатуре нескольких гостей; иначе клавиатура только
 * у владельца `mkControl`. Отчёт `StreamAccess*` с версией старее применённой отбрасывается.
 */
export const AgentReport = Schema.Union([
  Schema.TaggedStruct("StreamReady", {
    sessionId: Schema.String,
    streamUrl: Schema.String,
    protected: Schema.optional(Schema.Boolean),
    sharedKeyboard: Schema.optional(Schema.Boolean),
  }),
  /** `end` — только при `running: false`, по коду выхода из обёртки `cg-game-exit`. */
  Schema.TaggedStruct("GameState", {
    sessionId: Schema.String,
    running: Schema.Boolean,
    end: Schema.optional(GameEnd),
    endReason: Schema.optional(GameEndReason),
  }),
  Schema.TaggedStruct("Heartbeat", { sessionIds: Schema.Array(Schema.String) }),
  /**
   * `dialog` — заголовок модального окна Steam в контейнере (до 120 символов, без
   * переводов строк); нет поля — окно не менялось, `null` — окна нет.
   */
  Schema.TaggedStruct("SessionStage", {
    sessionId: Schema.String,
    stage: SessionStage,
    dialog: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  /**
   * Накопленное с начала игры, раз в 60 с и в конце (upsert `session_metrics`);
   * `null` в ресурсах — ни одного удачного замера.
   */
  Schema.TaggedStruct("SessionMetrics", {
    sessionId: Schema.String,
    gameSeconds: NonNegativeInt,
    peakVramBytes: Schema.NullOr(Schema.Number),
    peakRamBytes: Schema.NullOr(Schema.Number),
    cpuCoresP95: Schema.NullOr(Schema.Number),
    gpuUtilP95: Schema.NullOr(Schema.Number),
    vramSource: VramSource,
  }),
  /** Раз в `STREAM_POINT_SECONDS`, пока идёт игра; не показала ни кадра — не шлётся. */
  Schema.TaggedStruct("GameFrames", {
    sessionId: Schema.String,
    ...GameFrames.fields,
  }),
  Schema.TaggedStruct("InstallStage", {
    jobId: Schema.String,
    stage: InstallStage,
  }),
  Schema.TaggedStruct("InstallProgress", {
    jobId: Schema.String,
    bytesDownloaded: NonNegativeInt,
    bytesTotal: NonNegativeInt,
  }),
  /**
   * `shared` — установка опубликована в общую библиотеку: `path` — папка версии,
   * `prefix: null` — шаблон префикса не собрался.
   */
  Schema.TaggedStruct("InstallFinished", {
    jobId: Schema.String,
    sizeBytes: NonNegativeInt,
    buildId: Schema.String,
    shared: Schema.optional(
      Schema.Struct({
        path: Schema.String,
        prefix: Schema.NullOr(SharedPrefix),
        runtimes: Schema.Array(SharedRuntime),
      }),
    ),
  }),
  /** Скачано, нужно `sizeBytes` в общей библиотеке; агент ждёт `PublishInstall`. */
  Schema.TaggedStruct("InstallNeedsSpace", {
    jobId: Schema.String,
    sizeBytes: NonNegativeNumber,
  }),
  Schema.TaggedStruct("InstallFailed", {
    jobId: Schema.String,
    reason: Schema.String,
  }),
  /**
   * `cleanupPending: true` — остановка зависла и повторяется в фоне: сессия остаётся
   * в heartbeat, слот освободит heartbeat без неё.
   */
  Schema.TaggedStruct("Stopped", {
    sessionId: Schema.String,
    cloudSynced: Schema.Boolean,
    profileSaved: Schema.Boolean,
    cleanupPending: Schema.optional(Schema.Boolean),
  }),
  Schema.TaggedStruct("Failed", {
    sessionId: Schema.String,
    reason: Schema.String,
    cleanupPending: Schema.optional(Schema.Boolean),
  }),
  Schema.TaggedStruct("WorkerStats", { stats: WorkerStats }),
  /** Итог `DeleteGame`: игры нет (или не было). */
  Schema.TaggedStruct("GameDeleted", { appId: Schema.Int }),
  Schema.TaggedStruct("GameDeleteFailed", {
    appId: Schema.Int,
    reason: Schema.String,
  }),
  /** Итог `DeleteSharedVersion`: папки версии нет (или не было). */
  Schema.TaggedStruct("SharedVersionDeleted", { versionId: Schema.String }),
  Schema.TaggedStruct("SharedVersionDeleteFailed", {
    versionId: Schema.String,
    reason: Schema.String,
  }),
  /** Итог `SweepSharedLibrary`: `missing` — пути из `keep*`, которых нет в хранилище. */
  Schema.TaggedStruct("SharedLibrarySwept", {
    missing: Schema.Array(Schema.String),
  }),
  /** Selkies принял таблицу (`POST /api/tokens`). */
  Schema.TaggedStruct("StreamAccessApplied", {
    sessionId: Schema.String,
    version: NonNegativeInt,
  }),
  Schema.TaggedStruct("StreamAccessFailed", {
    sessionId: Schema.String,
    version: NonNegativeInt,
    reason: Schema.String,
  }),
  /** Пакет скачан, нужно `sizeBytes` в общей библиотеке; агент ждёт `GrantOwnGameSpace`. */
  Schema.TaggedStruct("OwnGameNeedsSpace", {
    copyId: Schema.String,
    sizeBytes: NonNegativeNumber,
  }),
  Schema.TaggedStruct("OwnGamePlaced", { copyId: Schema.String }),
  /** `reason` показывается админу у копии как есть. */
  Schema.TaggedStruct("OwnGamePlaceFailed", {
    copyId: Schema.String,
    reason: Schema.String,
  }),
  /** Итог `RemoveOwnGame`: пакета нет (или не было). */
  Schema.TaggedStruct("OwnGameRemoved", { copyId: Schema.String }),
  Schema.TaggedStruct("OwnGameRemoveFailed", {
    copyId: Schema.String,
    reason: Schema.String,
  }),
  /** Ответ на команду `SessionWindows`; `null` — список получить не удалось. */
  Schema.TaggedStruct("SessionWindows", {
    requestId: Schema.String,
    windows: Schema.NullOr(Schema.Array(SessionWindow)),
  }),
]);
export type AgentReport = typeof AgentReport.Type;

/** `token` не действует или принадлежит не `workerId`. */
export class AgentUnauthorized extends Schema.TaggedError<AgentUnauthorized>()(
  "AgentUnauthorized",
  {},
) {}

/** Вызов по соединению без активного `agent.connect`. */
export class AgentNotConnected extends Schema.TaggedError<AgentNotConnected>()(
  "AgentNotConnected",
  {},
) {}

/** Пределы `SteamLibrary`: файлы пишет чужой клиент, раздуть сообщение и базу они не должны. */
export const steamLibraryLimits = {
  accounts: 5,
  collections: 200,
  idLength: 200,
  nameLength: 100,
  /** Дат на аккаунт и игр на все его коллекции вместе. */
  apps: 20_000,
} as const;

/**
 * Данные клиента Steam одного аккаунта. `lastPlayed` — appId → секунды Unix. Поля нет — файл
 * не прочитан, известное раньше остаётся в силе.
 */
export const SteamLibrary = Schema.Struct({
  steamId: Schema.String,
  collections: Schema.optional(Schema.Array(SteamCollection)),
  lastPlayed: Schema.optional(Schema.Record(Schema.String, Schema.Int)),
});
export type SteamLibrary = typeof SteamLibrary.Type;

/**
 * Новая версия профиля. Принимается, только если `baseVersion` равна текущей в
 * `profiles` (`null` — профиля не было). Принятый коммит с `steamLoginSeeded` снимает
 * ожидающий вход: профиль уже хранит его. `steamLoginPutAt` — эхо `SteamLoginSeed.putAt`:
 * снимается только этот вход; `null` или нет поля при посеве — снимается любой текущий.
 * `steamLoginResetAt` — эхо поля команды, если агент стёр вход Steam. `steamLibraries` — по
 * аккаунтам, входившим в этот Steam.
 */
export const ProfileCommit = Schema.Struct({
  userId: Schema.String,
  baseVersion: Schema.NullOr(Schema.Int),
  objectKey: Schema.String,
  sizeBytes: NonNegativeInt,
  steamLoginSeeded: Schema.Boolean,
  steamLoginPutAt: Schema.optional(Schema.NullOr(Schema.String)),
  steamLoginResetAt: Schema.optional(Schema.String),
  steamLibraries: Schema.optional(Schema.Array(SteamLibrary)),
});
export type ProfileCommit = typeof ProfileCommit.Type;

/**
 * Жизнь соединения агента = жизнь потока `agent.connect`: обрыв — воркер отключён; сам
 * завершился — подключился более новый агент с тем же `workerId` или токен отозван.
 * `agent.report` и `agent.profileCommit` идут по тому же WebSocket. `agent.logs` —
 * отдельный RPC, чтобы пачки строк не задерживали отчёты в общей очереди; на дефект
 * «неизвестный тег» (его возвращает старый оркестратор) агент перестаёт слать логи до
 * переподключения.
 */
export const AgentRpcs = RpcGroup.make(
  Rpc.make("agent.connect", {
    payload: AgentConnect,
    success: AgentCommand,
    error: AgentUnauthorized,
    stream: true,
  }),
  Rpc.make("agent.report", {
    payload: AgentReport,
    error: AgentNotConnected,
  }),
  Rpc.make("agent.profileCommit", {
    payload: ProfileCommit,
    success: Schema.Struct({ accepted: Schema.Boolean }),
    error: AgentNotConnected,
  }),
  Rpc.make("agent.logs", {
    payload: AgentLogBatch,
    error: AgentNotConnected,
  }),
);
