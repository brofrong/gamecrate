// Строка очереди на экране загрузки вместо «Ждём свободный сервер» (дизайн §5/§7,
// спека §5): место игрока, сколько человек ждёт и оценка времени. Разделитель « · »,
// как у других составных подписей экрана загрузки (`loadingSteps.ts`). План
// «Автомасштабирование», задача 10 «Запускаем для вас сервер»: пока для очереди
// поднимается облачный сервер (`queue.cloudStartingSince`), строка — своя, вместо
// обычного места в очереди.
import type { CloudStage, SessionQueue } from "@cg/rpc";

/**
 * Русское склонение «человек»: «человека» при остатке 2–4 по модулю 10, кроме
 * диапазона 11–14 по модулю 100 («12 человек», но «22 человека»); иначе «человек».
 */
function waitingWord(total: number): string {
  const mod10 = total % 10;
  const mod100 = total % 100;
  if (mod100 >= 11 && mod100 <= 14) return "человек";
  if (mod10 >= 2 && mod10 <= 4) return "человека";
  return "человек";
}

/**
 * Оценка времени: `null` — окно оценки не набрало данных («оцениваем…»); больше 60 —
 * «больше часа» (оркестратор отдаёт 61 ровно в этом смысле); иначе «≈ N мин».
 */
function etaPart(etaMinutes: number | null): string {
  if (etaMinutes === null) return "оцениваем…";
  if (etaMinutes > 60) return "больше часа";
  return `≈ ${etaMinutes} мин`;
}

/** Сколько обычно занимает поднятие облачного сервера (задача 10): 2 минуты. */
const CLOUD_BOOT_MS = 120_000;

/**
 * Этап поднятия сервера словами игрока (решение владельца 2026-12-07: видно, что сервер
 * поднимается и на каком он этапе): `ordering` — Selectel выделяет машину и готовит
 * диск, `booting` — машина загружается и подключается к нам.
 */
const CLOUD_STAGE_TEXT: Record<CloudStage, string> = {
  ordering: "выделяем машину",
  booting: "система загружается",
};

/**
 * «Запускаем для вас сервер · выделяем машину · ≈ N мин» — пока с начала поднятия
 * (`since`) не прошло 2 минуты, иначе «почти готово» (момент готовности не угадываем
 * точнее). Этап (`stage`) вставляется, если известен. `N` — остаток до 2 минут в минутах,
 * вверх, не меньше 1 — строка не должна показывать «≈ 0 мин».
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
 * «Вы 3-й в очереди · ждут 7 человек · ≈ 10 мин» — вместо «Ждём свободный сервер»
 * (спека §5/§7), пока `SessionView.queue` не `null`. `position` считает самого игрока.
 * `cloudStartingSince` задан (задача 10) — вместо места в очереди показываем, что для
 * игрока поднимается облачный сервер; `now` — «сейчас» экрана загрузки (как у других
 * его таймеров, см. `loadingSteps.ts`).
 */
export function queueLine(queue: SessionQueue, now: Date): string {
  const { position, total, etaMinutes, cloudStartingSince, cloudStage } = queue;
  if (cloudStartingSince !== null) {
    return cloudLine(new Date(cloudStartingSince), cloudStage, now);
  }
  return `Вы ${position}-й в очереди · ждут ${total} ${waitingWord(total)} · ${etaPart(etaMinutes)}`;
}
