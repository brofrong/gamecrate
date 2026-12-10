// Состояние сессии в памяти агента и ошибки, обрывающие её.
import type {
  AgentCommand,
  AgentReport,
  OwnGamePackage,
  SessionStage,
  StreamAccessEntry,
} from "@cg/rpc";
import { Data, type Deferred, type Scope, type Semaphore } from "effect";
import type { TailHandle } from "../logs/tails";
import type { Overlays } from "../Overlay";
import type { MetricsAccumulator } from "../SessionMetrics";
import type { DialogState } from "../stageOutput";

export type StartSession = Extract<AgentCommand, { _tag: "StartSession" }>;
/** Команды сессий; команды установки идут в Installer (см. OrchestratorLink). */
export type SessionCommand = Extract<
  AgentCommand,
  { _tag: "StartSession" | "StopSession" | "SetStreamAccess" }
>;

export type Phase = "starting" | "ready" | "stopping";

/**
 * Как убрать контейнер в конце сессии: `remove` — удалить (`rm -f`) вместе со
 * слоями (профиль сохранён или контейнер не нужен), `stop` — только остановить,
 * контейнер и слои остаются (`profile-unsaved`).
 */
export type CleanupMode = "remove" | "stop";

/** Итог сессии для оркестратора. */
export type Outcome = Extract<AgentReport, { _tag: "Stopped" | "Failed" }>;

/**
 * Замеры игры сессии (`SessionMetrics`): накопленное и момент, до которого
 * время игры уже учтено.
 */
export interface GameMetrics {
  readonly acc: MetricsAccumulator;
  lastAt: number;
}

/** Число маркеров облака; `unknown` — подсчёт не удался (exec упал, grep вернул ошибку). */
export type CloudCount = number | "unknown";

export interface Session {
  readonly sessionId: string;
  readonly userId: string;
  /** Версия профиля, из которой собран дом (`null` — профиля не было). */
  readonly baseVersion: number | null;
  readonly appId: number;
  /** Пакет своей игры (`StartSession.ownGame`, метка `cg.own-game`); нет — Steam-игра. */
  readonly ownGame: OwnGamePackage | undefined;
  /**
   * Игра Epic Games Store (`StartSession.egs`, метка `EGS_GAME_LABEL`; план
   * «Epic Games Store»); нет — не EGS-игра. Код обмена сюда не попадает —
   * он только в `launch` (секрет).
   */
  readonly egs: { readonly appName: string } | undefined;
  readonly slot: number;
  readonly name: string;
  readonly overlays: Overlays;
  readonly streamUrl: string;
  /**
   * Контейнер создан этой сессией (или подхвачен). Нет — `create` не удался,
   * возможно из-за чужого или остановленного контейнера с тем же именем: его не трогаем.
   */
  created: boolean;
  phase: Phase;
  /** Вход §4 вписан этим агентом перед стартом (для `ProfileCommit.steamLoginSeeded`). */
  seeded: boolean;
  /** Метка вписанного входа (`SteamLoginSeed.putAt`, для `ProfileCommit.steamLoginPutAt`). */
  seedPutAt: string | undefined;
  /**
   * Размер журнала подключения Steam перед стартом контейнера с посевом —
   * отсюда `watchSeededLogin` читает ответ на посеянный вход; `undefined` —
   * посева не было или размер узнать не удалось (наблюдения нет).
   */
  loginLogOffset: number | undefined;
  /**
   * Момент сброса входа Steam, эхом которого агент стёр вход перед стартом
   * (для `ProfileCommit.steamLoginResetAt`); `undefined` — стирания в этом
   * запуске не было.
   */
  loginResetAt: string | undefined;
  gameRunning: boolean;
  /** Последний отправленный этап запуска (`undefined` — ещё ни одного). */
  stage: SessionStage | undefined;
  /**
   * Сглаженное состояние окна Steam-клиента из второй строки
   * `cg-session-stage` (задача 4, план «Окна Steam при запуске»):
   * `current` — то, что уже сообщено отчётом `SessionStage.dialog`.
   */
  dialog: DialogState;
  /**
   * Число маркеров облака при последнем опросе, где игра ещё шла, или перед
   * SIGTERM при остановке (игра не запускалась — нет). Выгрузки во время игры
   * (в т.ч. при её запуске) так не принимаются за итоговую.
   */
  cloudBaseline: CloudCount | undefined;
  /**
   * Замеры ресурсов с начала игры (`watchGame`); `undefined` — игра не
   * запускалась при этом агенте (подхваченная с уже идущей игрой сессия не
   * замеряется: её прежние замеры уже у оркестратора) или итог уже отправлен.
   */
  metrics: GameMetrics | undefined;
  /** Пришёл `StopSession`. */
  readonly stopRequested: Deferred.Deferred<void>;
  /** Хвосты журналов Steam и вывода контейнера (Task 6); `undefined` — ещё не начаты. */
  tails: TailHandle | undefined;
  /**
   * Пароль контейнера (`PASSWD`), добавленный в `LogSink.addSecret` — на
   * `launch` или на переусыновление (`adoptRunning`) после перезапуска агента
   * (итоговое ревью, Important I3); `undefined` — секрета нет (сервис логов
   * выключен) или контейнер не нёс известного пароля. `cleanupOnce` убирает
   * его через `removeSecret` по этому значению.
   */
  password: string | undefined;
  /**
   * Главный ключ защищённого режима Selkies (`SELKIES_MASTER_TOKEN`),
   * добавленный в `LogSink.addSecret` на тех же условиях, что и `password`
   * (задача 4): заводится на `launch`, если оркестратор прислал
   * `StartSession.streamToken`, или читается из окружения на переусыновление
   * (`adoptRunning`); `undefined` — сессия без защищённого стрима.
   */
  masterToken: string | undefined;
  /**
   * Таблица токенов, которую агент знает и держит у себя: ставится на
   * `launch` для свежего защищённого запуска (таблица «только владелец» из
   * `streamToken`) — отсюда `lifecycle` шлёт её Selkies до `StreamReady`.
   * У подхваченной сессии (`adoptRunning`) остаётся `undefined`, даже если
   * ключ известен: агент не знает, какую таблицу Selkies уже выдал, и не
   * шлёт POST заново (задача 5, `SetStreamAccess`, обновит явно).
   */
  access:
    | {
        readonly version: number;
        readonly tokens: ReadonlyArray<StreamAccessEntry>;
      }
    | undefined;
  /**
   * Контейнер сессии несёт образную метку {@link SHARED_KEYBOARD_LABEL}
   * (задача 1 «общая клавиатура»): Selkies этого образа читает `kb_control`
   * из таблицы `/api/tokens` и пускает к клавиатуре нескольких гостей
   * одновременно. Читается один раз через `docker.inspect` — на `launch`
   * сразу после создания контейнера, на переусыновление (`adoptRunning`) —
   * из уже сделанного там inspect; `false`, если метки нет или inspect не
   * удался (не валит сессию).
   */
  sharedKeyboard: boolean;
  /**
   * Собственный скоуп сессии: форкнутые в него хвосты журналов закрываются
   * вместе с ним на любом исходе (успех/ошибка/отмена), а не живут до
   * закрытия общего скоупа сервиса (ревью Task 6, Issue #2).
   */
  readonly scope: Scope.Closeable;
  /**
   * По одному POST `/api/tokens` этой сессии за раз (ревью задачи 5, Important
   * #1): без замка `postOwnerTable`, `setStreamAccess` и `repostAccess` могут
   * слать Selkies свои таблицы параллельно, и какая осядет последней —
   * решает не версия, а порядок сетевых ответов. Каждый держатель замка
   * читает `session.access` заново прямо перед своим POST — только внутри
   * замка это значение достоверно.
   */
  readonly accessLock: Semaphore.Semaphore;
}

/** Контейнер, в котором выполняются проверки. */
export type Target = Pick<Session, "name" | "appId" | "ownGame" | "egs">;

/**
 * Сессию нельзя продолжать: убрать контейнер со слоями и сообщить `Failed`
 * (после готовности стрима — только остановить, см. `fail`).
 */
export class Abort extends Data.TaggedError("Abort")<{
  readonly reason: string;
  readonly cause?: unknown;
}> {}

/** Проверка в контейнере не дала ответа (неожиданный код выхода). */
export class CheckFailed extends Data.TaggedError("CheckFailed")<{
  readonly message: string;
}> {}
