// Строка очереди на экране загрузки вместо «Ждём свободный сервер». Пока для очереди
// поднимается облачный сервер (`queue.cloudStartingSince`), вместо места — своя строка.
import type { CloudStage, SessionQueue } from "@cg/rpc";

/** `null` — окно оценки не набрало данных; 61 оркестратор отдаёт в смысле «больше часа». */
function etaPart(etaMinutes: number | null): string | null {
  if (etaMinutes === null) return null;
  if (etaMinutes > 60) return "больше часа";
  return `≈ ${etaMinutes} мин`;
}

/** Место и оценка порознь; `eta: null` — оценки ещё нет. */
export type QueueParts = {
  readonly place: string;
  readonly eta: string | null;
};

/** Обычное время поднятия облачного сервера (его же берёт оценка «До игры»). */
export const CLOUD_BOOT_MS = 120_000;

/**
 * Решение владельца: игроку видно, на каком этапе сервер. `ordering` — Selectel выделяет
 * машину и готовит диск, `booting` — машина загружается и подключается к нам.
 */
const CLOUD_STAGE_TEXT: Record<CloudStage, string> = {
  ordering: "выделяем машину",
  booting: "система загружается",
};

/**
 * После 2 минут — «почти готово»: момент готовности точнее не угадываем. Остаток округляем
 * вверх и не ниже 1, чтобы не показать «≈ 0 мин».
 */
function cloudParts(
  since: Date,
  stage: CloudStage | null,
  now: Date,
): QueueParts {
  const head =
    stage === null
      ? "Запускаем для вас сервер"
      : `Запускаем для вас сервер · ${CLOUD_STAGE_TEXT[stage]}`;
  const elapsedMs = now.getTime() - since.getTime();
  if (elapsedMs > CLOUD_BOOT_MS) {
    return { place: head, eta: "почти готово" };
  }
  const minutesLeft = Math.max(
    1,
    Math.ceil((CLOUD_BOOT_MS - elapsedMs) / 60_000),
  );
  return { place: head, eta: `≈ ${minutesLeft} мин` };
}

export function queueParts(queue: SessionQueue, now: Date): QueueParts {
  const { position, etaMinutes, cloudStartingSince, cloudStage } = queue;
  if (cloudStartingSince !== null) {
    return cloudParts(new Date(cloudStartingSince), cloudStage, now);
  }
  return {
    place: position > 1 ? `Вы ${position}-й в очереди` : "Вы следующий",
    eta: etaPart(etaMinutes),
  };
}

/**
 * `position` и `total` считают самого игрока. Первому — «Вы следующий», а не «1-й из 1»:
 * игрок должен понять, что следующий сервер его. Размер очереди не пишем, только тех, кто
 * за первым.
 */
export function queueLine(queue: SessionQueue, now: Date): string {
  const { place, eta } = queueParts(queue, now);
  const line = `${place} · ${eta ?? "оцениваем…"}`;
  const behind = queue.total - queue.position;
  return queue.cloudStartingSince === null && queue.position <= 1 && behind > 0
    ? `${line} · за вами ещё ${behind}`
    : line;
}
