// Строка очереди на экране загрузки вместо «Ждём свободный сервер». Пока для очереди
// поднимается облачный сервер (`queue.cloudStartingSince`), вместо места — своя строка.
import type { CloudStage, SessionQueue } from "@cg/rpc";

/** `null` — окно оценки не набрало данных; 61 оркестратор отдаёт в смысле «больше часа». */
function etaPart(etaMinutes: number | null): string {
  if (etaMinutes === null) return "оцениваем…";
  if (etaMinutes > 60) return "больше часа";
  return `≈ ${etaMinutes} мин`;
}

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
function cloudLine(since: Date, stage: CloudStage | null, now: Date): string {
  const head =
    stage === null
      ? "Запускаем для вас сервер"
      : `Запускаем для вас сервер · ${CLOUD_STAGE_TEXT[stage]}`;
  const elapsedMs = now.getTime() - since.getTime();
  if (elapsedMs > CLOUD_BOOT_MS) {
    return `${head} · почти готово`;
  }
  const minutesLeft = Math.max(
    1,
    Math.ceil((CLOUD_BOOT_MS - elapsedMs) / 60_000),
  );
  return `${head} · ≈ ${minutesLeft} мин`;
}

/**
 * `position` и `total` считают самого игрока. Первому — «Вы следующий», а не «1-й из 1»:
 * игрок должен понять, что следующий сервер его. Размер очереди не пишем, только тех, кто
 * за первым.
 */
export function queueLine(queue: SessionQueue, now: Date): string {
  const { position, total, etaMinutes, cloudStartingSince, cloudStage } = queue;
  if (cloudStartingSince !== null) {
    return cloudLine(new Date(cloudStartingSince), cloudStage, now);
  }
  if (position > 1) {
    return `Вы ${position}-й в очереди · ${etaPart(etaMinutes)}`;
  }
  const behind = total - position;
  return behind > 0
    ? `Вы следующий · ${etaPart(etaMinutes)} · за вами ещё ${behind}`
    : `Вы следующий · ${etaPart(etaMinutes)}`;
}
