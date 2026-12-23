// Местное время игрока — «псевдо-UTC»: миллисекунды, сдвинутые на смещение пояса. Дни, часы и
// недели после этого — целочисленная арифметика, без `Intl` в правилах.
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const DEFAULT_ZONE = "Europe/Moscow";

const formatters = new Map<string, Intl.DateTimeFormat | null>();

/** `null` — такого пояса нет; имя приходит от клиента. */
const formatterOf = (timeZone: string): Intl.DateTimeFormat | null => {
  const known = formatters.get(timeZone);
  if (known !== undefined) return known;
  let made: Intl.DateTimeFormat | null = null;
  try {
    made = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    // Непонятное имя не запоминаем: их бесконечно много.
    return null;
  }
  formatters.set(timeZone, made);
  return made;
};

export const safeTimeZone = (timeZone: string | null): string =>
  timeZone !== null && timeZone !== "" && formatterOf(timeZone) !== null
    ? timeZone
    : DEFAULT_ZONE;

/** Доли секунды `Intl` не отдаёт — переносим сами. */
export const toLocalMs = (at: Date, timeZone: string): number => {
  const formatter = formatterOf(timeZone) ?? formatterOf(DEFAULT_ZONE);
  const part: Record<string, number> = {};
  for (const { type, value } of formatter?.formatToParts(at) ?? [])
    part[type] = Number(value);
  return (
    Date.UTC(
      part["year"] ?? 1970,
      (part["month"] ?? 1) - 1,
      part["day"] ?? 1,
      part["hour"] ?? 0,
      part["minute"] ?? 0,
      part["second"] ?? 0,
    ) + at.getUTCMilliseconds()
  );
};

export const dayOf = (localMs: number): number => Math.floor(localMs / DAY);

/** Полночь даты; `month` — с единицы. */
export const dayStart = (year: number, month: number, day: number): number =>
  Date.UTC(year, month - 1, day);

export const msOfDay = (localMs: number): number =>
  localMs - dayOf(localMs) * DAY;

export const dateOf = (
  localMs: number,
): { readonly year: number; readonly month: number; readonly day: number } => {
  const date = new Date(localMs);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
};

/** 1 января 1970 — четверг, поэтому до понедельника три дня. */
const mondayShift = 3;

/** 1 — понедельник, 7 — воскресенье. */
export const weekday = (localMs: number): number =>
  ((dayOf(localMs) + mondayShift) % 7) + 1;

/** Номер недели; у соседних недель номера соседние. */
export const weekOf = (localMs: number): number =>
  Math.floor((dayOf(localMs) + mondayShift) / 7);

export const overlapMs = (
  start: number,
  end: number,
  from: number,
  to: number,
): number => Math.max(0, Math.min(end, to) - Math.max(start, from));
