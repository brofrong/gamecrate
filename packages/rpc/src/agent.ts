// Протокол агента воркера ↔ оркестратор (группа `agent.*`). Обслуживается только
// оркестратором на `GET /agent` (Bearer — токен этого сервера, спека §3); в
// `AppRpcs` не входит — браузерный API её никогда не обслуживает.
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { AgentLogBatch } from "./logs";
import { OwnGamePackage } from "./ownGames";
import { InstallStage, SessionStage } from "./session";
import { StreamAccessEntry } from "./streamAccess";

const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * Сессия, которая уже идёт на воркере в момент подключения агента (после
 * переподключения или перезапуска оркестратора). `streamUrl` — внутренний адрес
 * Selkies в сети `cg-sessions`; `gameRunning` — жив ли процесс игры.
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

/**
 * Единственный допустимый внутренний адрес Selkies сессии в сети
 * `cg-sessions`: `http://cg-session-<sessionId>:8080`.
 */
export const sessionStreamUrl = (sessionId: string) =>
  `http://cg-session-${sessionId}:${selkiesPort}`;

/**
 * `streamUrl` — ровно адрес Selkies этой сессии (`sessionStreamUrl`): http,
 * хост `cg-session-<sessionId>`, порт 8080, без пути, query и учётных данных.
 * Оркестратор не записывает, а api не проксирует никакой другой адрес — иначе
 * подделанный отчёт агента превратил бы прокси стрима в SSRF.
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

/** Неотрицательное число байт (или мегабайт/секунд — везде, где считаем по данным хоста). */
const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * Железо воркера — снимается агентом один раз при подключении (`/proc/cpuinfo`,
 * `/proc/meminfo`, `nvidia-smi`, `/sys/block/*`, спека §«Как устроено сейчас»).
 * `disks` — физические диски и RAID-массивы (без `loop*`/`ram*`/`zram*`/`dm-*`);
 * `members` у RAID — имена дисков-членов (`md/slaves/`), у остальных — пусто.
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
 * Версии и сборки воркера — снимаются агентом один раз при подключении.
 * `driver` — версия драйвера NVIDIA (`nvidia-smi`), `null` — GPU нет или
 * `nvidia-smi` недоступен; `steamClientBuiltAt` — mtime `STEAM_CLIENT_DIR`
 * (ISO), `null` — каталог не смонтирован или недоступен. `agentVersion` —
 * `CG_VERSION` агента (деплой ставит тег релиза, по умолчанию `dev`);
 * `optional` — поля нет у агента до задачи 4. `egs: true` — агент умеет
 * ставить и запускать игры Epic Games Store (Legendary, план «Epic Games
 * Store»); поля нет у старого агента — он принял бы игру EGS за Steam,
 * поэтому оркестратор не даёт ему ни сессий, ни установок EGS. `optional` —
 * старый оркестратор лишнее поле просто не читает.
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
 * Приложение в общей библиотеке воркера с ролью `gamestore` — по одному на
 * `steamapps/appmanifest_<id>.acf` (игры и служебные пакеты: Proton, Steam
 * Linux Runtime). `sizeBytes` — `SizeOnDisk` манифеста (нет — 0).
 */
export const LibraryApp = Schema.Struct({
  appId: Schema.Int,
  name: Schema.String,
  sizeBytes: NonNegativeNumber,
});
export type LibraryApp = typeof LibraryApp.Type;

/**
 * Текущая загрузка воркера — отчёт `WorkerStats` раз в ~5 с (спека: оркестратор
 * хранит только последний снимок, без истории). GPU-поля и `filesystems`
 * пусты/`null`, если измерить не удалось (нет GPU, `nvidia-smi` упал,
 * `statfs` не прошёл) — карточка в админке покажет «нет данных», не упадёт.
 * `library` — содержимое общей библиотеки, только у агента с ролью
 * `gamestore` (вкладка «Игры» админки); у остальных поля нет. `ownGames` —
 * пакеты своих игр, установленные на воркере (планировщик сравнивает с
 * `StartSession.ownGame`); нет поля — старый агент, своих игр ещё не умеет.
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
        Schema.Literals(["scratch", "steamClient", "library"]),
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

/**
 * Подключение агента. `workerId` — имя воркера из конфига агента; слот `i`
 * на воркере — UDP-порт `udpPortBase + i`, публичный IP — `publicIp`.
 * `installs` — id задач установки, чьи контейнеры у агента ещё живы (роль
 * `gamestore`; снимок для переподключения, как `running` для сессий).
 * `hardware`/`versions` — снимок железа и версий воркера (админка, спека
 * 2026-10-28); необязательные — старый агент без этих полей совместим.
 *
 * `token` — постоянный токен сервера (`cgw_…`, тот же, что в `Authorization:
 * Bearer` апгрейда): оркестратор сверяет, что токен принадлежит именно
 * `workerId`, иначе поток падает с `AgentUnauthorized` (спека §3: чужой
 * `workerId` со своим токеном — отказ). Проверка апгрейда одна этого не
 * гарантирует: она пускает любой действующий токен, а `workerId` приходит уже
 * в сообщении. `RedactedFromValue`, а не `Redacted` — значение приходит с
 * провода простой строкой (см. `SteamLoginSeed`).
 *
 * `capabilities` — что умеет агент сверх базового протокола:
 * `LOGS_CAPABILITY = "logs"` — шлёт `agent.logs`, спека 2026-12-07 «Логи в
 * админке»; `STREAM_ACCESS_CAPABILITY = "stream-access"` — принимает
 * `SetStreamAccess`, спека «Ссылка на сессию». Нет поля — старый агент, ни
 * логи, ни токены стрима не ждём. Оркестратор шлёт `FlushLogs`/
 * `SetStreamAccess` только агенту с соответствующей способностью.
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
});
export type AgentConnect = typeof AgentConnect.Type;

/**
 * Ссылка на объект профиля пользователя в `profiles` — передаётся агенту,
 * чтобы он собрал дом сессии/установки из актуальной версии (спека §6).
 */
export const ProfileRef = Schema.Struct({
  version: Schema.Int,
  objectKey: Schema.String,
});
export type ProfileRef = typeof ProfileRef.Type;

/**
 * Вход в Steam, который агент вписывает в дом контейнера перед запуском
 * сессии или установщика (спека §4): оркестратор получил его QR-входом на
 * сайте и прикладывает к следующей команде пользователя — клиент Steam
 * в контейнере входит этим аккаунтом сам. `accountName` и `refreshToken` никогда не должны
 * попасть в лог, БД или браузер — отсюда `Redacted`; по WebSocket агенту они
 * всё равно уходят (кодирование `SteamLoginSeed` отдаёт исходную строку),
 * только `console.log`/`String()`/`JSON.stringify` их не печатают.
 *
 * `Schema.Redacted` ожидает на входе уже обёрнутый `Redacted` (не декодируется
 * из простого JSON-значения), поэтому для сырых значений с провода нужен
 * `RedactedFromValue` — он декодирует значение в `Redacted` и кодирует его
 * обратно в исходное значение (P2 из общего контекста плана).
 *
 * `putAt` — когда оркестратор положил этот вход (ISO 8601, мс; не секрет):
 * агент возвращает его в `ProfileCommit.steamLoginPutAt`, и конец сессии
 * убирает только этот вход, а не положенный игроком заново тем временем.
 * Нет поля — старый оркестратор.
 */
export const SteamLoginSeed = Schema.Struct({
  accountName: Schema.RedactedFromValue(Schema.String),
  steamId: Schema.String,
  refreshToken: Schema.RedactedFromValue(Schema.String),
  putAt: Schema.optional(Schema.String),
});
export type SteamLoginSeed = typeof SteamLoginSeed.Type;

/**
 * Запуск игры Epic Games Store в сессии (план «Epic Games Store»):
 * `appName` — код приложения EGS (`egs.app_name` каталога), `exchangeCode` —
 * одноразовый код, которым агент входит в Legendary контейнера привязанным
 * аккаунтом игрока (`Redacted` — как `SteamLoginSeed`, секрет по проводу
 * всё же уходит агенту, но не печатается). `accountId`/`displayName` —
 * аккаунт Epic, которым происходит вход (для журналов и экрана сессии).
 */
export const EgsLaunch = Schema.Struct({
  appName: Schema.String,
  exchangeCode: Schema.RedactedFromValue(Schema.String),
  accountId: Schema.String,
  displayName: Schema.String,
});
export type EgsLaunch = typeof EgsLaunch.Type;

/**
 * Установка игры Epic Games Store в общую библиотеку (план «Epic Games
 * Store»): `appName` — код приложения EGS, `exchangeCode` — одноразовый код
 * входа Legendary (`Redacted`, как `EgsLaunch`), `update` — переустановить
 * уже установленную игру новой версией, а не ставить с нуля.
 */
export const EgsInstall = Schema.Struct({
  appName: Schema.String,
  exchangeCode: Schema.RedactedFromValue(Schema.String),
  update: Schema.Boolean,
});
export type EgsInstall = typeof EgsInstall.Type;

/**
 * Команда оркестратора агенту: поднять или погасить контейнер сессии,
 * запустить или отменить установку игры в общую библиотеку, удалить игру из
 * неё (`DeleteGame`, итог — `GameDeleted`/`GameDeleteFailed`; всё — роль
 * `gamestore`).
 * `steamLogin` — ожидающий вход пользователя для посева (`SteamLoginSeeds`
 * оркестратора); `null` — его нет. `InstallGame.steamLoginTimeoutSeconds` —
 * сколько установщик ждёт входа клиента Steam (ответа на его попытку входа
 * в журнале подключения, отсчёт — с этой попытки, а не с первых строк
 * журнала: клиенту может потребоваться время, чтобы начать её) до
 * `InstallFailed` «Войдите в Steam» (из текущих `SessionSettings`).
 * `StartSession.display` — размер экрана стрима (белый список спеки
 * «меню сессии»: 1280×720/1920×1080/2560×1440), оркестратор берёт его из
 * настроек стрима пользователя (`displaySizeOf`/`allowedDisplaySize`); нет
 * поля (старый оркестратор) — агент использует 1920×1080. Разрешение идущей
 * сессии не меняется — поле читается только при старте контейнера.
 * `steamLoginResetAt` — ISO-момент, когда админ сбросил вход Steam этого
 * пользователя (`/admin`, часть 3); есть — агент стирает вход Steam из
 * восстановленного дома (спека §4: `ConnectCache` в `local.vdf`, пользователи
 * в `loginusers.vdf`, `Accounts` в `config.vdf`, `AutoLoginUser`/
 * `RememberPassword` в `registry.vdf`; сохранения не трогает) до посева
 * `steamLogin`, если он тоже есть. `undefined` — сброса не было.
 * `StartSession.ownGame` — есть, значит `appId` — своя игра (запускать пакет
 * `<slug>/<version>` из `ownGame`, а не Steam); нет поля — обычный Steam-запуск,
 * как раньше.
 * `StartSession.maxBitrateMbps` — потолок битрейта Selkies (Мбит/с) из
 * действующего тарифа пользователя (спека 2026-11-10 §2, Task 8); нет поля
 * (старый оркестратор) — агент берёт потолок 40 Мбит/с.
 * `StartSession.egs`/`InstallGame.egs` — есть, значит `appId` — игра Epic
 * Games Store (план «Epic Games Store»): запускать/ставить её через
 * Legendary указанным аккаунтом, а не Steam-клиентом; нет поля — обычный
 * Steam-запуск/установка, как раньше.
 * `OpenTunnel` — открыть канал тоннеля стрима (спека 2026-11-09 §4):
 * WebSocket `/agent/tunnel/<tunnelId>` к оркестратору со своим токеном в
 * `Authorization: Bearer`, по нему — одно соединение с Selkies сессии
 * `sessionId` (`cg-session-<id>:8080` на этом сервере, протокол — `tunnel.ts`).
 * `FlushLogs` — дослать буфер логов до конца и подтвердить (`agent.logs` с
 * `flushed: flushId`) перед удалением облачного сервера (спека 2026-12-07
 * §«Загрузка облачного сервера»); только агенту с `LOGS_CAPABILITY`.
 * `StartSession.streamToken` — токен владельца, с которым агент сразу
 * заводит Selkies в secure mode (спека «Ссылка на сессию»); нет поля —
 * старый оркестратор, сессия идёт без токенов (как раньше). Таблицу гостей
 * агент получает потом, отдельной командой.
 * `SetStreamAccess` — вся таблица токенов секции сессии целиком (не дельта):
 * оркестратор шлёт её при каждом изменении состава гостей, `version` растёт
 * монотонно — агент отбрасывает версию старше уже применённой (случай двух
 * команд в полёте одновременно). Отчёт — `StreamAccessApplied`/
 * `StreamAccessFailed` с тем же `version`. Только агенту с
 * `STREAM_ACCESS_CAPABILITY`.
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
]);
export type AgentCommand = typeof AgentCommand.Type;

/**
 * Причина `InstallFailed`, когда установщику нужен вход в Steam: профиля и
 * посеянного входа нет или Steam не вошёл за `steamLoginTimeoutSeconds` (спека
 * §4: раньше — «запустите любую уже установленную игру», теперь — вход по QR
 * на сайте: `/library`, профиль, экран сессии). Оркестратор показывает её
 * владельцу задачи как есть (а не общую «Не удалось установить игру»).
 */
export const steamLoginRequiredReason = "Войдите в Steam";

/**
 * Причина `InstallFailed` установки игры Epic Games Store, когда Legendary
 * не смог войти переданным `exchangeCode` (код истёк или отозван). Показывается
 * владельцу задачи как есть, как `steamLoginRequiredReason`.
 */
export const epicInstallLoginReason =
  "Не удалось войти в Epic Games — подключите Epic заново";

/**
 * Откуда пиковая VRAM сессии (спека §4.1): `process` — сумма памяти процессов
 * GPU, чьи host PID принадлежат контейнеру сессии; `gpu_total` — занятая на
 * карте целиком минус занятая до старта игры (запасной путь).
 */
export const VramSource = Schema.Literals(["process", "gpu_total"]);
export type VramSource = typeof VramSource.Type;

/**
 * Чем закончилась игра (спека 2026-10-29 §4.2, `session_metrics.game_end`):
 * `quit` — процесс игры вышел сам с кодом 0, `error` — с ненулевым, `crash` —
 * убит сигналом (или контейнер неожиданно остановился), `stopped` — сессию
 * остановили раньше, `unknown` — код выхода узнать не удалось. Агент в
 * `GameState` шлёт только `quit`/`error`/`crash`/`unknown`.
 */
export const GameEnd = Schema.Literals([
  "quit",
  "crash",
  "error",
  "stopped",
  "unknown",
]);
export type GameEnd = typeof GameEnd.Type;

/**
 * Почему закончилась игра, когда это важно показать игроку (`GameState.endReason`):
 * `epicLogin` — лаунчер EGS-игры (`cg-egs-launch`) не вошёл в Epic Games кодом
 * обмена и вышел с кодом 3. Отдельное поле, а не новое значение `GameEnd`:
 * старый оркестратор не декодировал бы весь отчёт с неизвестным `end`, а
 * лишнее необязательное поле он просто не читает.
 */
export const GameEndReason = Schema.Literals(["epicLogin"]);
export type GameEndReason = typeof GameEndReason.Type;

/**
 * Причина окончания сессии, когда лаунчер EGS-игры не вошёл в Epic Games
 * (`GameEndReason` `epicLogin`): оркестратор пишет её в `failReason`, сайт
 * показывает игроку как есть.
 */
export const epicSessionLoginReason =
  "Не удалось войти в Epic Games. Попробуйте запустить игру ещё раз; если не поможет — заново привяжите Epic в профиле.";

/**
 * Причина `Failed` сессии, когда её контейнер неожиданно пропал или
 * остановился (`failReasons.containerGone` агента): оркестратор пишет такой
 * сессии `game_end = crash` (спека 2026-10-29 §4.2).
 */
export const containerGoneReason = "Игровой сервер неожиданно остановился";

/**
 * Отчёт агента: стрим готов (`streamUrl` — внутренний адрес Selkies), состояние
 * процесса игры, heartbeat со списком живых сессий, этап запуска контейнера
 * сессии до появления игрового окна (`SessionStage`) или этап задачи установки
 * (`InstallStage`) — экран загрузки, прогресс/итог установки, контейнер
 * остановлен (`cloudSynced` — Steam Cloud успел синхронизироваться,
 * `profileSaved` — профиль выгружен и принят), сбой с причиной.
 *
 * `StreamReady.protected` — Selkies поднят в secure mode, с `streamToken`
 * (спека «Ссылка на сессию»); нет поля — старый агент или сессия без токена,
 * как раньше (публичный доступ по URL). `StreamReady.sharedKeyboard` —
 * контейнер сессии несёт образную метку `ru.gamecrate.selkies.shared-
 * keyboard` (задача 1 «общая клавиатура»): Selkies этой сессии понимает
 * `kb_control` и пускает к клавиатуре нескольких гостей одновременно; нет
 * поля или `false` — старый образ или метки нет, клавиатуру держит только
 * владелец `mkControl`. `StreamAccessApplied`/`StreamAccessFailed` — итог
 * `SetStreamAccess` с тем же `version`, что в команде (оркестратор
 * отбрасывает отчёт с версией старее уже примененной).
 */
export const AgentReport = Schema.Union([
  Schema.TaggedStruct("StreamReady", {
    sessionId: Schema.String,
    streamUrl: Schema.String,
    protected: Schema.optional(Schema.Boolean),
    sharedKeyboard: Schema.optional(Schema.Boolean),
  }),
  /**
   * Процесс игры запущен/завершился. `end` — при `running: false`: чем
   * закончилась игра (код выхода из обёртки `cg-game-exit`); нет поля —
   * старый агент. `endReason` — особая причина выхода (`GameEndReason`); нет
   * поля — обычный выход (или старый агент).
   */
  Schema.TaggedStruct("GameState", {
    sessionId: Schema.String,
    running: Schema.Boolean,
    end: Schema.optional(GameEnd),
    endReason: Schema.optional(GameEndReason),
  }),
  Schema.TaggedStruct("Heartbeat", { sessionIds: Schema.Array(Schema.String) }),
  /**
   * Этап запуска + окно Steam поверх него (план «Окна Steam при запуске»):
   * `dialog` — заголовок модального окна клиента Steam в контейнере сессии
   * (например, «Error - Steam», аккаунт уже играет на другом компьютере);
   * нет поля — окно не менялось с прошлого отчёта (старый агент тоже не
   * шлёт поле); `null` — окна нет (пропало); строка — заголовок (до 120
   * символов, без переводов строк).
   */
  Schema.TaggedStruct("SessionStage", {
    sessionId: Schema.String,
    stage: SessionStage,
    dialog: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  /**
   * Замеры ресурсов игры (спека §4.1): накопленное с начала игры целиком — раз
   * в 60 с, пока игра идёт, и при её конце (оркестратор делает upsert строки
   * `session_metrics`). `gameSeconds` — сколько шла игра; `null` в ресурсах —
   * замер не удался (ни одного удачного); `vramSource` — источник пика VRAM.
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
  Schema.TaggedStruct("InstallStage", {
    jobId: Schema.String,
    stage: InstallStage,
  }),
  Schema.TaggedStruct("InstallProgress", {
    jobId: Schema.String,
    bytesDownloaded: NonNegativeInt,
    bytesTotal: NonNegativeInt,
  }),
  Schema.TaggedStruct("InstallFinished", {
    jobId: Schema.String,
    sizeBytes: NonNegativeInt,
    buildId: Schema.String,
  }),
  Schema.TaggedStruct("InstallFailed", {
    jobId: Schema.String,
    reason: Schema.String,
  }),
  /**
   * Итог сессии. `cleanupPending: true` — контейнер ещё не убран (остановка
   * зависла, агент повторяет её в фоне): сессия ещё в heartbeat агента, слот
   * выпустит heartbeat без неё. Нет поля или `false` — контейнер уже убран
   * или остановлен.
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
  /** Снимок текущей загрузки воркера, раз в ~5 с (админка, вкладка «Воркеры»). */
  Schema.TaggedStruct("WorkerStats", { stats: WorkerStats }),
  /** Итог `DeleteGame`: игры в библиотеке больше нет (или не было). */
  Schema.TaggedStruct("GameDeleted", { appId: Schema.Int }),
  Schema.TaggedStruct("GameDeleteFailed", {
    appId: Schema.Int,
    reason: Schema.String,
  }),
  /** `SetStreamAccess` применена Selkies (`POST /api/tokens` принял таблицу). */
  Schema.TaggedStruct("StreamAccessApplied", {
    sessionId: Schema.String,
    version: NonNegativeInt,
  }),
  /** `SetStreamAccess` не применилась (Selkies не ответил, контейнер упал и т. п.). */
  Schema.TaggedStruct("StreamAccessFailed", {
    sessionId: Schema.String,
    version: NonNegativeInt,
    reason: Schema.String,
  }),
]);
export type AgentReport = typeof AgentReport.Type;

/**
 * `agent.connect` отклонён: `token` не действует (отозван, заменён новым или
 * не существует) или принадлежит другому серверу, не `workerId`.
 */
export class AgentUnauthorized extends Schema.TaggedError<AgentUnauthorized>()(
  "AgentUnauthorized",
  {},
) {}

/** `agent.report`/`agent.profileCommit` пришёл по соединению без активного `agent.connect`. */
export class AgentNotConnected extends Schema.TaggedError<AgentNotConnected>()(
  "AgentNotConnected",
  {},
) {}

/**
 * Выгрузка новой версии профиля пользователя. `baseVersion` — версия, от
 * которой агент отталкивался (`null` — профиля ещё не было); принимается,
 * только если она совпадает с текущей версией в `profiles` (устаревшая
 * базовая версия отклоняется — спека §6). `steamLoginSeeded` — профиль
 * сохранён после посева `steamLogin` этой сессией/установкой: принятый такой
 * коммит снимает ожидающий вход пользователя у оркестратора (профиль уже
 * хранит вход, сеять его снова незачем). `steamLoginPutAt` — эхо
 * `SteamLoginSeed.putAt` посеянного входа: снимается только он, а вход,
 * положенный игроком после старта, остаётся. Без посева поля нет; посев без
 * метки (старый агент или оркестратор) — поля нет или `null`, и снимается
 * любой текущий вход, как раньше. `steamLoginResetAt` — эхо того же поля
 * команды (`StartSession`/`InstallGame`), если агент стёр вход Steam в этом
 * запуске; нет поля — стирания не было.
 */
export const ProfileCommit = Schema.Struct({
  userId: Schema.String,
  baseVersion: Schema.NullOr(Schema.Int),
  objectKey: Schema.String,
  sizeBytes: NonNegativeInt,
  steamLoginSeeded: Schema.Boolean,
  steamLoginPutAt: Schema.optional(Schema.NullOr(Schema.String)),
  steamLoginResetAt: Schema.optional(Schema.String),
});
export type ProfileCommit = typeof ProfileCommit.Type;

/**
 * `agent.connect` — поток команд воркеру; жизнь соединения агента = жизнь этого
 * потока (обрыв → воркер отключён; поток завершился сам — подключился более новый
 * агент с тем же `workerId`, либо токен сервера отозвали). Токен не того
 * сервера — поток падает с `AgentUnauthorized`. `agent.report` и
 * `agent.profileCommit` — по тому же WebSocket, на котором открыт
 * `agent.connect`. `agent.logs` — отдельный RPC (не в `agent.report`), чтобы
 * пачки строк не стояли в одной очереди с отчётами и не задерживали их (спека
 * 2026-12-07); старый оркестратор отвечает на него дефектом «неизвестный тег»,
 * и агент просто перестаёт слать логи до переподключения (Task 5).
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
  // Task 5: оркестратор проверяет baseVersion и upsert'ит `profiles`.
  Rpc.make("agent.profileCommit", {
    payload: ProfileCommit,
    success: Schema.Struct({ accepted: Schema.Boolean }),
    error: AgentNotConnected,
  }),
  // Task 4: оркестратор пишет пачку в таблицу логов.
  Rpc.make("agent.logs", {
    payload: AgentLogBatch,
    error: AgentNotConnected,
  }),
);
