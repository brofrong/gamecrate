// Решение «сколько облачных серверов создать, какие удалить» — чистая функция без Effect и БД,
// её зовёт цикл `CloudScaler` каждые ~5 с.
import type { CloudServerState, CloudSettings } from "@cg/rpc";

/** Облачный сервер, как его видит решение (подмножество полей таблицы облачных серверов). */
export type ScaleServer = {
  readonly id: string;
  readonly state: CloudServerState;
  readonly createdAt: Date;
  readonly busy: boolean;
  readonly deleteRequested: boolean;
  /**
   * Готовый сервер входит во `freeSlots` — его агент на связи. Агент отключился — места он не
   * даёт, и его удаление свободных мест не убавляет. Для создающихся (`PENDING_STATES`) не
   * читается: они считаются местом сами.
   */
  readonly contributesSlot: boolean;
};

export type ScaleInput = {
  readonly settings: CloudSettings;
  readonly now: Date;
  readonly paused: boolean;
  /** Steam-сессии в очереди, которым негде встать. */
  readonly waiting: number;
  /** Свободные места на онлайн-серверах, своих и облачных `ready`. */
  readonly freeSlots: number;
  /** Только живые состояния — удалённые/проваленные сюда не попадают. */
  readonly servers: ReadonlyArray<ScaleServer>;
};

export type ScaleDecision = {
  readonly create: number;
  readonly drain: ReadonlyArray<string>;
};

/** Серверы, которые ещё не отдают место, но уже считаются «свободными» (каскада нет). */
const PENDING_STATES = new Set<CloudServerState>([
  "requested",
  "creating",
  "booting",
]);

/**
 * Окно минут часа для удаления лишнего облачного сервера: конец оплаченного часа, по умолчанию
 * xx:50–xx:58, инклюзивно. Минуты часа совпадают в UTC и MSK, поэтому часовой пояс `now` не важен.
 */
export const inDeleteWindow = (now: Date, settings: CloudSettings): boolean => {
  const minute = now.getUTCMinutes();
  return (
    minute >= settings.deleteWindowStartMinute &&
    minute <= settings.deleteWindowEndMinute
  );
};

/**
 * Создание и удаление считаются от одного снимка и не видят решений друг друга — проще и
 * предсказуемо, расхождение сглаживает следующий тик (~5 с).
 */
export const planScale = (input: ScaleInput): ScaleDecision => {
  const { settings, now, paused, waiting, freeSlots, servers } = input;

  // Выключенное автомасштабирование удаляет по тем же правилам, будто минимум и запас 0;
  // создание же останавливается прямо (ниже), а не через min/max.
  const min = settings.enabled ? settings.minServers : 0;
  const spare = settings.enabled ? settings.spareSlots : 0;

  const pending = servers.filter((s) => PENDING_STATES.has(s.state)).length;
  const live0 = servers.length;
  const free0 = freeSlots + pending;

  const need = Math.max(0, waiting + spare - free0);
  const create =
    !settings.enabled || paused
      ? 0
      : Math.max(
          0,
          Math.min(settings.maxServers - live0, Math.max(need, min - live0)),
        );

  // По ходу перебора live/free уменьшаются, чтобы не удалить больше, чем позволяют запас и минимум.
  const drained = new Set<string>();
  let live = live0;
  let free = free0;

  // Сколько свободных мест уходит с сервером: создающийся — одно (он
  // посчитан в `free0`), готовый — одно, только если входит во `freeSlots`.
  const slotOf = (server: ScaleServer): number =>
    PENDING_STATES.has(server.state) ||
    (server.state === "ready" && server.contributesSlot)
      ? 1
      : 0;

  const applyDrain = (server: ScaleServer) => {
    drained.add(server.id);
    live -= 1;
    free -= slotOf(server);
  };

  // «Удалить сейчас» на незанятом сервере действует вне окна и минимума, на любом живом
  // состоянии, кроме `draining` — тот уже драйнится.
  for (const server of servers) {
    if (server.deleteRequested && !server.busy && server.state !== "draining") {
      applyDrain(server);
    }
  }

  // Удаление по окну: только простаивающие готовые серверы, только когда
  // никто не ждёт места, и только внутри окна конца оплаченного часа —
  // самый старый первым, пока остаётся запас и минимум.
  if (waiting === 0 && inDeleteWindow(now, settings)) {
    const idle = servers
      .filter((s) => s.state === "ready" && !s.busy && !drained.has(s.id))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    for (const server of idle) {
      if (free - slotOf(server) >= spare && live - 1 >= min) {
        applyDrain(server);
      } else {
        break;
      }
    }
  }

  return { create, drain: [...drained] };
};
