// Консоль загрузки облачного сервера: пока агент не подключился (или сервер так и не поднялся),
// единственный след — консоль Nova (`os-getConsoleOutput`) = serial `/dev/ttyS0`, куда `userData`
// (`stampLines`) пишет установку со штампами `HH:MM:SS`. Читается с начала при каждом опросе —
// `insertBootLines` сам отсекает уже сохранённые строки.
import { Db, insertBootLines } from "@cg/db";
import { maskSecrets, truncateLine } from "@cg/rpc";
import { Effect } from "effect";
import { stripVTControlCharacters } from "node:util";
import { Selectel, SelectelError } from "./Selectel";

/**
 * Штамп `stampLines`. Время проверяется диапазоном: цифры, которые не время (искажённая
 * консоль), — не штамп, строка идёт целиком.
 */
const STAMPED_LINE = /^([01]\d|2[0-3]):([0-5]\d):([0-5]\d) (.*)$/;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `\r` и ANSI (Grub, ядро, cloud-init до `stampLines`) убираются. Консоль не несёт дату: штамп
 * — время UTC в дату `readAt`, а оказался позже `readAt` — значит, с предыдущих суток (чтение
 * после полуночи UTC), дата сдвигается назад. Строки без штампа получают время чтения.
 * Искажённый не-ASCII не правится и не фильтруется.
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
 * Последняя строка сетевой пробы (`netProbe`, `userData.ts`), которая идёт уже после `ready`:
 * только по ней `CloudScaler` (case `"ready"`) понимает, что строки `cg-net …` дочитаны и консоль
 * больше не опрашивать.
 */
const DONE_MARKER = "cg-net done";

/**
 * Строки сохраняются за `name` — именем сервера, не воркера: воркера может ещё не быть. Каждая
 * строка маскируется и обрезается как строки агента (`maskSecrets` + `truncateLine`): в выводе
 * `install.sh` может мелькнуть токен воркера или пароль из `userData`. `true` — увиден
 * `DONE_MARKER` (ищется до маскировки: маркер короткий и секретов не несёт).
 *
 * Не падает и не кидает дефект ни при каком сбое (Selectel, сервер уже удалён, БД —
 * `insertBootLines` делает `orDie`): вызывающие (`prepareDelete`, `advance`, сверка сирот)
 * не оборачивают её сами. Сбой — предупреждение в лог и `false`.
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
