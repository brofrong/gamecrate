// Консоль загрузки облачного сервера (спека 2026-12-07 «Логи в админке»,
// §«Загрузка облачного сервера»): пока агент не подключился (или сервер так
// и не поднялся), единственный след происходящего — консоль Nova
// (`os-getConsoleOutput`), которая ведёт себя как serial-порт `/dev/ttyS0`, в
// который `userData` (`stampLines`, `userData.ts`) пишет установку с
// отметками времени `HH:MM:SS`. Читается с начала при каждом опросе —
// `insertBootLines` (Task 2) сам отсекает уже сохранённые строки.
import { Db, insertBootLines } from "@cg/db";
import { maskSecrets, truncateLine } from "@cg/rpc";
import { Effect } from "effect";
import { stripVTControlCharacters } from "node:util";
import { Selectel, SelectelError } from "./Selectel";

/**
 * Строка консоли, которую `userData`/`stampLines` ставит перед каждой строкой
 * лога. Время проверяется диапазоном (00–23:00–59:00–59) — строка, где цифры
 * есть, но это не время (например, искажённая консоль), не штамп, идёт как
 * обычная строка целиком.
 */
const STAMPED_LINE = /^([01]\d|2[0-3]):([0-5]\d):([0-5]\d) (.*)$/;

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
 * Строка, означающая конец сетевой пробы (`netProbe`, `userData.ts`): он
 * печатает её последней, уже после того, как агент подключился и сервер стал
 * `ready` (Task 2) — только по ней цикл автомасштабирования (`CloudScaler`,
 * case `"ready"`) понимает, что строки `cg-net …` дочитаны и дальше можно не
 * опрашивать консоль.
 */
const DONE_MARKER = "cg-net done";

/**
 * Читает консоль облачного сервера `osServerId` и сохраняет её строки за
 * `name` (`cloudServer`/`workerId` строки лога — имя сервера, не воркера:
 * воркер может ещё не существовать, если агент не подключился). Каждая
 * строка маскируется и обрезается тем же путём, что и строки с агента
 * (`maskSecrets` + `truncateLine`, `ingest.ts`) — консоль несёт вывод
 * `install.sh`, где может мелькнуть токен воркера или пароль из `userData`.
 * Возвращает `true`, если среди разобранных строк (до маскировки и обрезки —
 * маркер короткий и секретов не несёт) есть сообщение, которое после
 * `trim()` оканчивается на `DONE_MARKER`.
 *
 * Не падает и не кидает дефект ни при каком сбое — ни Selectel (сервер уже
 * удалён между проверкой и чтением, сбой API), ни хранения (`insertBootLines`
 * сам превращает ошибку БД в дефект, `Effect.orDie`): каждый вызывающий код
 * (`prepareDelete`, `advance` booting→ready и чтение после `ready`, сверка
 * сирот) должен считать эту функцию безопасной и не оборачивать её сам. Оба
 * случая — предупреждение в лог и `false` (маркер не увиден), следующее
 * чтение (если до него дойдёт) попробует снова.
 */
export const captureBootConsole = (
  name: string,
  osServerId: string,
  now: Date,
): Effect.Effect<boolean, never, Db | Selectel> =>
  Effect.gen(function* () {
    const selectel = yield* Selectel;
    const text = yield* selectel.consoleOutput(osServerId);
    const parsed = parseConsole(text, now);
    const lines = parsed.map((line) => ({
      at: line.at,
      message: truncateLine(maskSecrets(line.message)),
    }));
    yield* insertBootLines(name, lines);
    return parsed.some((line) => line.message.trim().endsWith(DONE_MARKER));
  }).pipe(
    Effect.catch((error: SelectelError) =>
      Effect.logWarning("Cloud console read failed", {
        name,
        kind: error.kind,
        message: error.message,
      }).pipe(Effect.as(false)),
    ),
    Effect.catchDefect((defect) =>
      Effect.logWarning("Cloud console store failed", {
        name,
        error: String(defect),
      }).pipe(Effect.as(false)),
    ),
  );
