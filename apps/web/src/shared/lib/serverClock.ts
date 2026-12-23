import type { SessionView } from "@cg/rpc";
import { receivedAt } from "@/shared/lib/receivedAt";

let offsetMs = 0;

/**
 * На сколько часы сервера впереди часов игрока. `serverNow` приходит только во время загрузки, а
 * отсчёты до закрытия нужны и после неё, поэтому последняя поправка запоминается.
 */
export function serverOffset(view: SessionView | null): number {
  const serverNow = view?.timing?.serverNow;
  if (view !== null && serverNow !== undefined)
    offsetMs = Date.parse(serverNow) - receivedAt(view);
  return offsetMs;
}
