// Биллинг Selectel ролью member недоступен, поэтому расход считаем по своему прайсу.
// Selectel списывает за каждый час, которого коснулась работа сервера, а не за минуты.
const HOUR_MS = 3_600_000;

/**
 * Часы, которых касается `[start, end)`: 13:55–14:05 → 2, 13:00–14:00 → 1.
 * Границы часов UTC и Москвы совпадают (сдвиг +3 ровно в часах), поэтому пояс не важен.
 * Обрезку по периоду (сегодня/месяц по Москве) делает вызывающий (`apps/api/src/admin/cloud.ts`).
 */
export const billedHours = (start: Date, end: Date): number => {
  const startMs = start.getTime();
  const endMs = end.getTime();
  if (endMs <= startMs) return 0;
  const startHour = Math.floor(startMs / HOUR_MS);
  const lastTouchedHour = Math.floor((endMs - 1) / HOUR_MS);
  return lastTouchedHour - startHour + 1;
};
