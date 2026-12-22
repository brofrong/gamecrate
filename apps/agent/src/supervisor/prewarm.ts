// Файлы игры читаются в страничный кэш, пока запускается Steam: библиотека на медленном диске, и
// без прогрева игра ждёт его уже перед глазами игрока. Том сессии читает те же inode, что и мы.
import { lstat, open, readdir } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { Duration, Effect } from "effect";

const MAX_BYTES = 2 * 1024 ** 3;
const MAX_FILES = 20_000;
/** К этому времени игра уже читает диск сама. */
const TIMEOUT = Duration.seconds(40);
const READERS = 4;
const CHUNK = 1024 * 1024;

/** Чтобы прогрев не вытеснил из кэша остальное, ему достаётся не больше восьмой части памяти. */
export const prewarmBudget = (memory = totalmem()) =>
  Math.min(MAX_BYTES, Math.floor(memory / 8));

interface WarmFile {
  readonly path: string;
  readonly size: number;
}

/** Ссылки не разыменовываются: шаблон префикса ссылается наружу. */
const listFiles = (dirs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const files: Array<WarmFile> = [];
    const queue = [...dirs];
    while (queue.length > 0 && files.length < MAX_FILES) {
      const dir = queue.shift() as string;
      const found = yield* Effect.promise(async () => {
        const entries = await readdir(dir, { withFileTypes: true }).catch(
          () => [],
        );
        return Promise.all(
          entries.map(async (entry) => {
            const path = join(dir, entry.name);
            const directory = entry.isDirectory();
            // У ссылок тоже: префикс Proton почти весь из них, и каждый inode — чтение с диска.
            const size = directory
              ? 0
              : await lstat(path).then(
                  (info) => (info.isFile() ? info.size : 0),
                  () => 0,
                );
            return { path, size, directory };
          }),
        );
      });
      for (const { path, size, directory } of found)
        if (directory) queue.push(path);
        else if (size > 0) files.push({ path, size });
    }
    return files;
  });

/**
 * Игра целиком не помещается — берутся мелкие файлы: на них медленный диск теряет больше всего
 * времени, а в огромных архивах игра читает лишь куски.
 */
export const prewarmPlan = (
  files: ReadonlyArray<WarmFile>,
  budget: number,
): ReadonlyArray<WarmFile> => {
  const plan: Array<WarmFile> = [];
  let left = budget;
  for (const file of [...files].sort((a, b) => a.size - b.size)) {
    if (file.size > left) break;
    left -= file.size;
    plan.push(file);
  }
  return plan;
};

const readThrough = (file: WarmFile, buffer: Uint8Array) =>
  Effect.acquireUseRelease(
    Effect.tryPromise(() => open(file.path, "r")),
    (handle) =>
      Effect.gen(function* () {
        let total = 0;
        while (true) {
          const { bytesRead } = yield* Effect.tryPromise(() =>
            handle.read(buffer, 0, buffer.byteLength, null),
          );
          if (bytesRead === 0) return total;
          total += bytesRead;
        }
      }),
    (handle) => Effect.promise(() => handle.close().catch(() => undefined)),
  ).pipe(Effect.orElseSucceed(() => 0));

export const prewarm = (
  dirs: ReadonlyArray<string>,
  budget = prewarmBudget(),
): Effect.Effect<{ readonly files: number; readonly bytes: number }> =>
  Effect.gen(function* () {
    const plan = [...prewarmPlan(yield* listFiles(dirs), budget)];
    let files = 0;
    let bytes = 0;
    const reader = Effect.gen(function* () {
      const buffer = new Uint8Array(CHUNK);
      while (true) {
        const file = plan.shift();
        if (file === undefined) return;
        // Не `bytes += yield*`: сумма читалась бы до ожидания, и читатели затирали бы друг друга.
        const read = yield* readThrough(file, buffer);
        bytes += read;
        files++;
      }
    });
    yield* Effect.all(
      Array.from({ length: READERS }, () => reader),
      { concurrency: READERS, discard: true },
    ).pipe(Effect.timeoutOption(TIMEOUT));
    return { files, bytes };
  });
