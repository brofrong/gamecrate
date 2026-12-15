// Места копий пакетов «Из ящика»: свои серверы и общая библиотека облачных серверов.
import { SHARED_PLACE } from "@cg/db";
import { OWN_GAMES_CAPABILITY, type WorkerStats } from "@cg/rpc";
import type { AgentHubShape } from "../agents/AgentHub";

type Hub = Pick<AgentHubShape, "connected" | "info">;

/**
 * Место копии и воркер, который её раскладывает. У общего места воркер — писатель;
 * `undefined` — писателя сейчас нет: копия ждёт, команда не уходит.
 */
export interface Place {
  readonly place: string;
  readonly workerId: string | undefined;
  readonly target: "local" | "shared";
}

export interface SharedPlaceInput {
  /** Админ включил общую библиотеку облака. */
  readonly enabled: boolean;
  /** Живые облачные серверы, созданные в режиме общей библиотеки. */
  readonly sharedMode: ReadonlySet<string>;
}

const canPlace = (hub: Hub, workerId: string): boolean =>
  hub.info(workerId)?.capabilities?.includes(OWN_GAMES_CAPABILITY) === true;

/**
 * Писатель общей копии: первый по id подключённый сервер общего режима, у которого
 * библиотека смонтирована, и агент умеет раскладку.
 */
export const sharedWriter = (
  hub: Hub,
  sharedMode: ReadonlySet<string>,
): string | undefined =>
  [...sharedMode]
    .sort()
    .find(
      (id) =>
        hub.connected().has(id) &&
        canPlace(hub, id) &&
        hub.info(id)?.sharedLibrary === "ready",
    );

/**
 * Места, где должна лежать копия каждого текущего пакета. Свой сервер — место, только
 * если он сообщает свои пакеты (`stats.ownGames`): иначе нельзя понять, что уже лежит.
 * Сервер общего режима играет из общей библиотеки и своим местом не бывает. Сервер в
 * обслуживании (`draining`) новых сессий не берёт: новая версия там только заняла бы диск,
 * а уже лежащие копии не трогаем — их уберёт смена версии, как везде.
 */
export const ownPlaces = (
  workers: ReadonlyArray<{
    readonly id: string;
    readonly stats: WorkerStats | null;
    readonly draining: boolean;
  }>,
  hub: Hub,
  shared: SharedPlaceInput,
): ReadonlyArray<Place> => {
  const connected = hub.connected();
  const local = workers
    .filter(
      ({ id, stats, draining }) =>
        !draining &&
        connected.has(id) &&
        !shared.sharedMode.has(id) &&
        stats?.ownGames !== undefined &&
        canPlace(hub, id) &&
        hub.info(id)?.roles.includes("worker") === true,
    )
    .map(({ id }): Place => ({ place: id, workerId: id, target: "local" }))
    .sort((a, b) => (a.place < b.place ? -1 : 1));
  if (!shared.enabled && shared.sharedMode.size === 0) return local;
  return [
    ...local,
    {
      place: SHARED_PLACE,
      workerId: sharedWriter(hub, shared.sharedMode),
      target: "shared",
    },
  ];
};
