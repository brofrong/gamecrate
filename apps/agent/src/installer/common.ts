// Общее для установщика: константы, причины отказов, интерфейс сервиса и
// ошибка прерывания установки — их используют оба конвейера (Steam, EGS),
// удаление игр и сам сервис.
import {
  type AgentCommand,
  type AgentReport,
  steamLoginRequiredReason,
} from "@cg/rpc";
import { Data, type Deferred, Duration, type Effect, type Queue } from "effect";

/** Метка контейнеров и томов установки: `cg.install=<jobId>`. */
export const INSTALL_LABEL = "cg.install";
export const INSTALL_POLL = Duration.seconds(2);
/**
 * Манифест не менялся столько (байты загрузки и распаковки, `StateFlags`) —
 * загрузка считается остановившейся.
 */
export const STALL_TIMEOUT = Duration.minutes(10);
/** Как часто `watch` пишет в лог «Install progress» ходом загрузки. */
export const INSTALL_PROGRESS_LOG_EVERY = Duration.minutes(1);

/** Причины `InstallFailed` (их видит пользователь). */
export const installReasons = {
  busy: "Установщик занят",
  stalled: "Загрузка остановилась",
  cancelled: "Установка отменена",
  dockerStart: "Не удалось запустить установщик",
  profileRestore: "Не удалось загрузить профиль пользователя",
  /** Профиля нет: Steam без входа ждал бы невидимый QR (оркестратор покажет как есть). */
  steamLogin: steamLoginRequiredReason,
  containerGone: "Установщик неожиданно остановился",
  stop: "Не удалось остановить установщик",
  promote: "Не удалось перенести игру в библиотеку",
  invalidCommand: "Некорректная команда установки",
  noSpace: "На сервере закончилось место",
  notGamestore: "Этот сервер не устанавливает игры",
  unexpected: "Внутренняя ошибка установщика",
  /** Legendary завершился без `CG-EGS-DONE`/`CG-EGS-LOGIN-FAILED` (см. `cg-egs-install`). */
  egsFailed: "Не удалось установить игру Epic Games",
  /** `update`, но каталога игры нет — иначе бинд создал бы его Docker, от root. */
  egsGameMissing: "Игра для обновления не найдена",
} as const;

/** Причины `GameDeleteFailed` (их видит администратор); иначе — текст ошибки. */
export const deleteReasons = {
  notGamestore: "Нет роли gamestore",
  installing: "Игра сейчас устанавливается",
  running: "Игра запущена",
  /** Идёт `PrefixTemplates.ensure`: удалять шаблон, в который пишет Proton, нельзя. */
  templateBuilding: "Собирается шаблон префикса",
  invalidCommand: "Некорректная команда удаления",
} as const;

export type InstallGame = Extract<AgentCommand, { _tag: "InstallGame" }>;

export interface InstallerShape {
  /** `InstallGame`; возвращается сразу, установка идёт в фоне. */
  readonly install: (command: InstallGame) => Effect.Effect<void>;
  /** `CancelInstall`: контейнер и scratch удаляются, `InstallFailed`. */
  readonly cancel: (jobId: string) => Effect.Effect<void>;
  /**
   * `DeleteGame`; возвращается сразу, удаление идёт в фоне (по одному за раз):
   * манифест и каталоги игры — в корзину, корзина — очистить; итог —
   * `GameDeleted` (Steam игру больше не видит, в том числе если её и не было)
   * или `GameDeleteFailed` (игра на месте: идёт её установка или перенос в
   * корзину сорвался и откатился).
   */
  readonly deleteGame: (appId: number) => Effect.Effect<void>;
  /** Идущие установки для `agent.connect.installs` (не больше одной). */
  readonly running: () => ReadonlyArray<string>;
  /** Отчёты установок в порядке возникновения. */
  readonly reports: Queue.Queue<AgentReport>;
}

/** Установку нельзя продолжать: убрать контейнер и scratch, `InstallFailed`. */
export class Abort extends Data.TaggedError("InstallAbort")<{
  readonly reason: string;
  readonly cause?: unknown;
}> {}

/** Поля задачи установки, общие для Steam и EGS. */
export interface InstallJob {
  readonly jobId: string;
  readonly appId: number;
  /** Имя контейнера установщика. */
  readonly name: string;
  /** Пришёл `CancelInstall`. */
  readonly cancelRequested: Deferred.Deferred<void>;
  /** `finishing` — игра скачана: отмена больше не принимается. */
  phase: "downloading" | "finishing";
}

/**
 * Единственная идущая установка; её читают оба конвейера, удаление игр и
 * сервис (`running`, отказ «занят»).
 */
export interface InstallState {
  current: InstallJob | undefined;
}

/** Неотрицательное целое из поля манифеста (байты); иначе `undefined`. */
export const count = (value: string | undefined) =>
  value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : undefined;
