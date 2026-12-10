// Входной файл сессий: представления (`SessionViews.ts`) и команды (`SessionCommands.ts`).
import { holdsSlot, isActive, terminalStates } from "@cg/db";

// Условия общие с оркестратором, поэтому живут в `@cg/db`.
export { holdsSlot, isActive, terminalStates };
export {
  activeView,
  isOwnSession,
  ownView,
  selectSessions,
} from "./SessionViews";
export {
  adminStop,
  clampInputAge,
  type EpicUnavailableResult,
  heartbeat,
  isEpicUnavailableResult,
  requestStop,
  requestStopAt,
  startSession,
  streamUrlOf,
} from "./SessionCommands";
