// Решение «сколько облачных серверов создать, какие удалить» (спека
// «Сколько серверов нужно» / «Удаление») — чистая функция, вызывается
// циклом `CloudScaler` каждые ~5 с (Task 4). Никакого Effect и БД: вход —
// снимок настроек и живых серверов, выход — число создать и id удалить.
import type { CloudServerState, CloudSettings } from "@cg/rpc";

/** Облачный сервер, как его видит решение (подмножество полей таблицы облачных серверов). */
export type ScaleServer = {
  readonly id: string;
  readonly state: CloudServerState;
  readonly createdAt: Date;
  readonly busy: boolean;
  readonly deleteRequested: boolean;
  /**
   * Готовый сервер входит во `freeSlots` — его агент на связи (итоговое
   * ревью, Important 2). Агент отключился — места он не даёт, и его
   * удаление свободных мест не убавляет. Для создающихся (`PENDING_STATES`)
   * не читается: они считаются местом сами.
   */
  readonly contributesSlot: boolean;
};

export type ScaleInput = {
  readonly settings: CloudSettings;
  readonly now: Date;
  readonly paused: boolean;
  /** Steam-сессии в очереди, которым негде встать (Task 4). */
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
 * Окно минут часа, когда разрешено удалять лишний облачный сервер (спека:
 * конец оплаченного часа, по умолчанию xx:50–xx:58). Минуты часа совпадают
 * в UTC и MSK, поэтому часовой пояс `now` не важен — инклюзивно с обеих
 * сторон.
 */
export const inDeleteWindow = (now: Date, settings: CloudSettings): boolean => {
  const minute = now.getUTCMinutes();
  return (
    minute >= settings.deleteWindowStartMinute &&
    minute <= settings.deleteWindowEndMinute
  );
};

/**
 * `planScale` — решение на один тик. Создание и удаление считаются от
 * одного и того же входного снимка (`create` не видит, что удаление сейчас
 * решило; удаление не видит, что создание решило) — проще и предсказуемо,
 * расхождение сглаживается следующим тиком (~5 с).
 */
export const planScale = (input: ScaleInput): ScaleDecision => {
  const { settings, now, paused, waiting, freeSlots, servers } = input;

  // Выключенное автомасштабирование — как если бы минимум и запас были 0
  // (спека: «удаляются по тем же правилам, будто минимум 0»); создание же
  // останавливается прямо (ниже), а не через min/max.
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

  // Удаление считается от того же снимка, но отдельно: по ходу перебора
  // live/free уменьшаются, чтобы не удалить больше, чем позволяют запас и
  // минимум.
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

  // Принудительное удаление: кто-то попросил удалить сервер (Task 4,
  // «Удалить сейчас»), и он сейчас не занят работой. Действует вне окна и
  // минимума, на любом живом состоянии, кроме уже «на обслуживании»
  // (повторно его возвращать незачем — оно уже драйнится).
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
