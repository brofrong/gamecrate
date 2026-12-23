import { dayOf, dayStart } from "./localTime";

/** Начала русских названий месяцев: Steam пишет «авг.», «мая», «июн.». */
const months = [
  "янв",
  "фев",
  "мар",
  "апр",
  "ма",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
];

/** Дата выхода из Steam Store («3 авг. 2023 г.»); `day` — номер дня или `null`, если его нет. */
export const releaseDate = (
  text: string | null,
): { readonly year: number; readonly day: number | null } | null => {
  const year = Number(text?.match(/\b(19|20)\d{2}\b/)?.[0]);
  if (!Number.isInteger(year)) return null;
  const parts = text?.match(/^(\d{1,2})\s+([а-я]+)/i);
  // «мар» стоит раньше «ма», поэтому «мая» не становится мартом, а «мар.» — маем.
  const month = months.findIndex((name) =>
    parts?.[2]?.toLowerCase().startsWith(name),
  );
  return {
    year,
    day:
      parts === null || parts === undefined || month === -1
        ? null
        : dayOf(dayStart(year, month + 1, Number(parts[1]))),
  };
};
