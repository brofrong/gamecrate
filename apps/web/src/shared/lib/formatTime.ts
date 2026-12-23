const MONTHS_SHORT = [
  "янв",
  "фев",
  "мар",
  "апр",
  "май",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
] as const;

const MONTHS_FULL = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
] as const;

/** «2 ч 14 м», «2 ч», «38 м», «0 м». */
export function formatMinutes(min: number): string {
  if (min <= 0) return "0 м";
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  if (hours === 0) return `${rest} м`;
  return rest === 0 ? `${hours} ч` : `${hours} ч ${rest} м`;
}

/** «7:40» — часы без паддинга, минуты всегда двузначные (панель и страница «Время»). */
export function formatHM(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `${hours}:${String(rest).padStart(2, "0")}`;
}

/** «1:12:05», «12:05», «0:07» — секунды как на часах; часы только от часа (меню сессии). */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const secs = String(total % 60).padStart(2, "0");
  return hours === 0
    ? `${minutes}:${secs}`
    : `${hours}:${String(minutes).padStart(2, "0")}:${secs}`;
}

/** «14 ч в игре», «38 мин в игре», «не запускалась». */
export function formatHoursInGame(min: number): string {
  if (min <= 0) return "не запускалась";
  const hours = Math.floor(min / 60);
  return hours > 0 ? `${hours} ч в игре` : `${min} мин в игре`;
}

/** «41 ч», «38 мин», пусто при нуле — для плитки игры. */
export function formatHoursShort(min: number): string {
  if (min <= 0) return "";
  const hours = Math.floor(min / 60);
  return hours > 0 ? `${hours} ч` : `${min} мин`;
}

function startOfLocalDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * «сегодня», «вчера», «21 окт» (этот год), «21 окт 2025» (другой год) — по местному времени.
 */
export function formatRelativeDate(iso: string, now: Date): string {
  const date = new Date(iso);
  const diffDays = Math.round(
    (startOfLocalDay(now) - startOfLocalDay(date)) / MS_PER_DAY,
  );
  if (diffDays === 0) return "сегодня";
  if (diffDays === 1) return "вчера";
  const day = date.getDate();
  const month = MONTHS_SHORT[date.getMonth()];
  return date.getFullYear() === now.getFullYear()
    ? `${day} ${month}`
    : `${day} ${month} ${date.getFullYear()}`;
}

const monthOfFormatter = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
});

/** «октября 2026» — по местному времени. Родительный падеж `Intl` даёт только рядом с числом. */
export function formatMonthOf(iso: string): string {
  const date = new Date(iso);
  const month = monthOfFormatter
    .formatToParts(date)
    .find((part) => part.type === "month");
  return `${month?.value} ${date.getFullYear()}`;
}

/** `"2026-10"` → «Октябрь 2026». */
export function formatMonth(month: string): string {
  const [yearStr, monthStr] = month.split("-");
  const year = Number(yearStr);
  const index = Number(monthStr) - 1;
  return `${MONTHS_FULL[index]} ${year}`;
}

export function monthShift(month: string, delta: -1 | 1): string {
  const [yearStr, monthStr] = month.split("-");
  let year = Number(yearStr);
  let m = Number(monthStr) + delta;
  if (m < 1) {
    m = 12;
    year -= 1;
  } else if (m > 12) {
    m = 1;
    year += 1;
  }
  return `${year}-${String(m).padStart(2, "0")}`;
}

/** Часовой пояс браузера в середине месяца: у летнего времени он зависит от даты. */
export function monthUtcOffset(month: string): number {
  const [year, monthNumber] = month.split("-").map(Number);
  // `|| 0`: у UTC вышел бы `-0`.
  return (
    -new Date(year ?? 0, (monthNumber ?? 1) - 1, 15).getTimezoneOffset() || 0
  );
}

/** По местному времени. */
export function currentMonth(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}
