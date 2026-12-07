// Консоль загрузки облачного сервера (спека 2026-12-07 «Логи в админке»,
// §«Загрузка облачного сервера»): пока агент не подключился (или сервер так
// и не поднялся), единственный след происходящего — консоль Nova
// (`os-getConsoleOutput`), которая ведёт себя как serial-порт `/dev/ttyS0`, в
// который `userData` (`stampLines`, `userData.ts`) пишет установку с
// отметками времени `HH:MM:SS`. Читается с начала при каждом опросе —
// `insertBootLines` (Task 2) сам отсекает уже сохранённые строки.
import { Db, insertBootLines } from "@cg/db";
import { Effect } from "effect";
import { stripVTControlCharacters } from "node:util";
import { Selectel, SelectelError } from "./Selectel";

/** Строка консоли, которую `userData`/`stampLines` ставит перед каждой строкой лога. */
const STAMPED_LINE = /^(\d\d):(\d\d):(\d\d) (.*)$/;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Разбирает текст консоли на строки с временем: `\r` и ANSI-последовательности
 * (переводы курсора, цвет — Grub, ядро, cloud-init до того, как заработал
 * `stampLines`) убираются, пустые строки пропускаются. Строка со штампом
 * `HH:MM:SS ...` — время UTC той же календарной даты, что `readAt` (консоль не
 * несёт дату, только время суток); если получившееся время позже `readAt` —
 * значит, штамп на самом деле с предыдущих суток (сервер читается спустя
 * какое-то время после полуночи UTC), и дата сдвигается на сутки назад.
 * Остальные строки (до `stampLines`, либо сам он не сработал) — время чтения
 * целиком, всей строкой как сообщение. Искажённый не-ASCII (повреждённая
 * консоль) не правится и не фильтруется — строка идёт как есть.
 */
export const parseConsole = (
  text: string,
  readAt: Date,
): ReadonlyArray<{ readonly at: Date; readonly message: string }> => {
  const cleaned = stripVTControlCharacters(text).replaceAll("\r", "");
  const result: Array<{ at: Date; message: string }> = [];
  for (const line of cleaned.split("\n")) {
    if (line === "") continue;
    const match = STAMPED_LINE.exec(line);
    if (match === null) {
      result.push({ at: readAt, message: line });
      continue;
    }
    const [, hh, mm, ss, message] = match as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    const stamped = new Date(
      Date.UTC(
        readAt.getUTCFullYear(),
        readAt.getUTCMonth(),
        readAt.getUTCDate(),
        Number(hh),
        Number(mm),
        Number(ss),
      ),
    );
    const at =
      stamped.getTime() > readAt.getTime()
        ? new Date(stamped.getTime() - ONE_DAY_MS)
        : stamped;
    result.push({ at, message });
  }
  return result;
};

/**
 * Читает консоль облачного сервера `osServerId` и сохраняет её строки за
 * `name` (`cloudServer`/`workerId` строки лога — имя сервера, не воркера:
 * воркер может ещё не существовать, если агент не подключился). Ошибка
 * Selectel (сервер уже удалён между проверкой и чтением, сбой API) —
 * предупреждение в лог, чтение следующего раза попробует снова; не падает.
 */
export const captureBootConsole = (
  name: string,
  osServerId: string,
  now: Date,
): Effect.Effect<void, never, Db | Selectel> =>
  Effect.gen(function* () {
    const selectel = yield* Selectel;
    const text = yield* selectel.consoleOutput(osServerId);
    yield* insertBootLines(name, parseConsole(text, now));
  }).pipe(
    Effect.catch((error: SelectelError) =>
      Effect.logWarning("Cloud console read failed", {
        name,
        kind: error.kind,
        message: error.message,
      }),
    ),
  );
