// Сессии пользователя в БД для `session.*` и прокси стрима: входной файл,
// собирающий представление `SessionView` (`SessionViews.ts`) и команды —
// создание, heartbeat и запрос остановки (`SessionCommands.ts`).
import { holdsSlot, isActive, terminalStates } from "@cg/db";

// Условия живут в `@cg/db` (общие с оркестратором); отсюда их импортируют
// админка и ссылки на сессию.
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
