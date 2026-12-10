// Общие условия выборки по сессиям и задачам установки: их пишут и читают
// оба процесса (api и оркестратор), и смысл «активной» строки у них должен
// совпадать — поэтому одно определение здесь, а не копия в каждом.
import { and, inArray, isNotNull, isNull, notInArray } from "drizzle-orm";
import {
  installJobs,
  type InstallJobState,
  sessions,
  type SessionState,
} from "./schema";

/** Терминальные состояния сессии (см. `isTerminalSessionState` в `@cg/rpc`). */
export const terminalStates: Array<SessionState> = ["ended", "failed"];

/** Условие «сессия активна» (не `ended`/`failed`). */
export const isActive = notInArray(sessions.state, terminalStates);

/**
 * Условие «слот воркера удерживается» — не то же самое, что `isActive`:
 * строка может быть уже `ended`/`failed`, но контейнер на GPU воркера ещё не
 * погашен (агент не прислал `Stopped`/`Failed`).
 */
export const holdsSlot = and(
  isNotNull(sessions.slot),
  isNull(sessions.slotReleasedAt),
);

/** Активные состояния задачи установки. */
export const activeInstallStates: Array<InstallJobState> = [
  "queued",
  "running",
];

/** Условие «задача установки активна» (`queued`/`running`). */
export const isActiveInstallJob = inArray(
  installJobs.state,
  activeInstallStates,
);
