// Строка очереди на экране загрузки вместо «Ждём свободный сервер». Пока для очереди
// поднимается облачный сервер (`queue.cloudStartingSince`), вместо места — своя строка.
import type { CloudStage, SessionQueue } from "@cg/rpc";

/** «12 человек», но «22 человека». */
function waitingWord(total: number): string {
  const mod10 = total % 10;
  const mod100 = total % 100;
  if (mod100 >= 11 && mod100 <= 14) return "человек";
  if (mod10 >= 2 && mod10 <= 4) return "человека";
  return "человек";
}

/** `null` — окно оценки не набрало данных; 61 оркестратор отдаёт в смысле «больше часа». */
function etaPart(etaMinutes: number | null): string {
  if (etaMinutes === null) return "оцениваем…";
  if (etaMinutes > 60) return "больше часа";
  return `≈ ${etaMinutes} мин`;
}

/** Обычное время поднятия облачного сервера. */
const CLOUD_BOOT_MS = 120_000;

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
 * `position` считает самого игрока. `now` — «сейчас» экрана загрузки, общее с его таймерами
 * (`loadingSteps.ts`).
 */

export function queueLine(queue: SessionQueue, now: Date): string {
  const { position, total, etaMinutes, cloudStartingSince, cloudStage } = queue;
  if (cloudStartingSince !== null) {
    return cloudLine(new Date(cloudStartingSince), cloudStage, now);
  }
  return `Вы ${position}-й в очереди · ждут ${total} ${waitingWord(total)} · ${etaPart(etaMinutes)}`;
}
