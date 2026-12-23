import type {
  AgentCommand,
  AgentReport,
  OwnGamePackage,
  SessionStage,
  SharedMount,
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
  {
    _tag:
      | "StartSession"
      | "StopSession"
      | "SetStreamAccess"
      | "SessionWindows"
      | "ForgetProfile";
  }
>;

export type Phase = "starting" | "ready" | "stopping";

/** `remove` — `rm -f` вместе со слоями; `stop` — контейнер и слои остаются (`profile-unsaved`). */
export type CleanupMode = "remove" | "stop";

export type Outcome = Extract<AgentReport, { _tag: "Stopped" | "Failed" }>;

/** `lastAt` — момент, до которого время игры уже учтено. */
export interface GameMetrics {
  readonly acc: MetricsAccumulator;
  lastAt: number;
}

/**
 * События выгрузки игры в журнале облака по порядку; `unknown` — журнал не прочитан (exec упал,
 * grep вернул ошибку).
 */
export type CloudEvents =
  ReadonlyArray<"started" | "done" | "failed"> | "unknown";

/** Сколько событий уже было. */
export type CloudBaseline = number | "unknown";

export interface Session {
  readonly sessionId: string;
  readonly userId: string;
  /** Версия профиля, из которой собран дом (`null` — профиля не было). */
  readonly baseVersion: number | null;
  readonly appId: number;
  /** Нет — не своя игра. */
  readonly ownGame: OwnGamePackage | undefined;
  /** Нет — не EGS-игра. Код обмена (секрет) сюда не попадает, он есть только в `launch`. */
  readonly egs: { readonly appName: string } | undefined;
  /** Нет — игра из локальной библиотеки. */
  readonly shared: SharedMount | undefined;
  readonly slot: number;
  readonly name: string;
  readonly overlays: Overlays;
  readonly streamUrl: string;
  /**
   * Создан этой сессией или подхвачен. Нет — `create` не удался, возможно из-за чужого
   * или остановленного контейнера с тем же именем: его не трогаем.
   */
  created: boolean;
  phase: Phase;
  /** Вход Steam посеян этим агентом перед стартом (для `ProfileCommit.steamLoginSeeded`). */
  seeded: boolean;
  /** Метка вписанного входа (`SteamLoginSeed.putAt`, для `ProfileCommit.steamLoginPutAt`). */
  seedPutAt: string | undefined;
  /**
   * Размер журнала подключения Steam перед стартом (байты): отсюда читается ответ на
   * посев. `undefined` — посева не было или размер не узнан (наблюдения нет).
   */
  loginLogOffset: number | undefined;
  /**
   * Эхо момента сброса входа Steam, по которому агент стёр вход перед стартом;
   * `undefined` — стирания в этом запуске не было.
   */
  loginResetAt: string | undefined;
  gameRunning: boolean;
  /** Последний отправленный этап; `undefined` — ещё ни одного. */
  stage: SessionStage | undefined;
  /**
   * Сглаженное окно Steam-клиента из второй строки `cg-session-stage`; `current` —
   * то, что уже сообщено отчётом `SessionStage.dialog`.
   */
  dialog: DialogState;
  /**
   * События облака при последнем опросе с идущей игрой или перед её закрытием: так выгрузки
   * во время игры (и при её запуске) не принимаются за итоговую. `undefined` — игра
   * не запускалась (или облака нет: своя и EGS-игра), облако не ждём.
   */
  cloudBaseline: CloudBaseline | undefined;
  /**
   * `undefined` — игра не запускалась при этом агенте (подхваченная с идущей игрой
   * сессия не замеряется: прежние замеры уже у оркестратора) или итог уже отправлен.
   */
  metrics: GameMetrics | undefined;
  readonly stopRequested: Deferred.Deferred<void>;
  /** `undefined` — хвосты журналов ещё не начаты. */
  tails: TailHandle | undefined;
  /**
   * Пароль Selkies, зарегистрированный в `LogSink`; `cleanupOnce` снимает его по этому значению.
   * `undefined` — контейнер не нёс известного пароля.
   */
  password: string | undefined;
  /** `SELKIES_MASTER_TOKEN`, тоже секрет в `LogSink`; `undefined` — стрим не защищён. */
  masterToken: string | undefined;
  /**
   * У подхваченной сессии `undefined` даже при известном ключе, пока не придёт
   * `SetStreamAccess`: агент не знает, какую таблицу Selkies уже выдал.
   */
  access:
    | {
        readonly version: number;
        readonly tokens: ReadonlyArray<StreamAccessEntry>;
      }
    | undefined;
  /**
   * Образ несёт {@link SHARED_KEYBOARD_LABEL}: его Selkies читает `kb_control` из
   * `/api/tokens` и пускает к клавиатуре нескольких гостей. `false` — метки нет или
   * inspect не удался.
   */
  sharedKeyboard: boolean;
  /** Контейнер стартовал с `CG_GPU_FACTS`: итог настоящей пробы ещё надо дождаться. */
  readonly gpuFactsGiven: boolean;
  /** Хвосты журналов закрываются с сессией на любом исходе, а не со скоупом сервиса. */
  readonly scope: Scope.Closeable;
  /**
   * Один POST `/api/tokens` за раз: иначе последней осядет таблица по порядку сетевых
   * ответов, а не по версии. `session.access` достоверно только внутри замка.
   */
  readonly accessLock: Semaphore.Semaphore;
}

export type Target = Pick<Session, "name" | "appId" | "ownGame" | "egs">;

/**
 * Сессию нельзя продолжать: контейнер со слоями убирается, `Failed`; после готовности
 * стрима — только останавливается (см. `fail`).
 */
export class Abort extends Data.TaggedError("Abort")<{
  readonly reason: string;
  readonly cause?: unknown;
}> {}

/** Проверка в контейнере не дала ответа (неожиданный код выхода). */
export class CheckFailed extends Data.TaggedError("CheckFailed")<{
  readonly message: string;
}> {}
