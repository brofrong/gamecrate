// Архив пакета «Из ящика»: размер распакованного, команда распаковки и `run`
// из команды запуска. Архив лежит в локальном scratch, поэтому листинг — прямой
// `Bun.spawn`, а распаковка в место раскладки — через `ShareCommand`.
import type { OwnArchiveFormat } from "@cg/rpc";
import { Data, Effect } from "effect";

/** `reason` уходит в `OwnGamePlaceFailed` и в админку как есть. */
export class PlaceError extends Data.TaggedError("PlaceError")<{
  readonly reason: string;
}> {}

/**
 * `-P`/`--absolute-names` не передаём: GNU tar тогда отбрасывает ведущий `/`,
 * отказывается от `..` и не пишет сквозь симлинк, а unzip срезает `../`.
 */
export const unpackArgv = (
  format: OwnArchiveFormat,
  archive: string,
  dest: string,
): Array<string> => {
  switch (format) {
    case "tar.gz":
      return ["tar", "-xzf", archive, "-C", dest];
    case "tar.zst":
      return ["tar", "--zstd", "-xf", archive, "-C", dest];
    case "zip":
      return ["unzip", "-q", archive, "-d", dest];
  }
};

const listArgv = (format: OwnArchiveFormat, archive: string) => {
  switch (format) {
    case "tar.gz":
      return ["tar", "--numeric-owner", "-tzvf", archive];
    case "tar.zst":
      return ["tar", "--zstd", "--numeric-owner", "-tvf", archive];
    case "zip":
      return ["unzip", "-Zt", archive];
  }
};

/**
 * Сумма обычных файлов листинга `tar -tv`. Размер — третье поле у GNU tar
 * (`права uid/gid размер …`) и пятое у bsdtar (`права ссылки uid gid размер …`).
 */
export const tarListBytes = (listing: string): number => {
  let total = 0;
  for (const line of listing.split("\n")) {
    if (!line.startsWith("-")) continue;
    const fields = line.trim().split(/\s+/);
    const size = Number(fields[1]?.includes("/") ? fields[2] : fields[4]);
    if (Number.isSafeInteger(size)) total += size;
  }
  return total;
};

const zipListBytes = (listing: string): number | undefined => {
  const match = /(\d+) bytes uncompressed/.exec(listing);
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

const unreadable = (detail: string) =>
  new PlaceError({
    reason: `Архив не читается: ${detail.trim().slice(-300) || "неизвестная ошибка"}`,
  });

/** Сколько байт займёт распакованный пакет — до распаковки, для проверки места. */
export const unpackedBytes = (
  archive: string,
  format: OwnArchiveFormat,
): Effect.Effect<number, PlaceError> =>
  Effect.tryPromise({
    try: async (signal) => {
      const proc = Bun.spawn(listArgv(format, archive), {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        signal,
      });
      const [code, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      return { code, stdout, stderr };
    },
    catch: (error) =>
      unreadable(error instanceof Error ? error.message : String(error)),
  }).pipe(
    Effect.flatMap(({ code, stdout, stderr }) => {
      if (code !== 0) return Effect.fail(unreadable(stderr));
      if (format !== "zip") return Effect.succeed(tarListBytes(stdout));
      const bytes = zipListBytes(stdout);
      return bytes === undefined
        ? Effect.fail(unreadable("нет итога unzip -Zt"))
        : Effect.succeed(bytes);
    }),
  );

const SAFE_WORD = /^[A-Za-z0-9._/-]+$/;

const quote = (word: string) =>
  SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * `run` из команды запуска `<путь> <аргументы>`: путь — первое слово (пробелов в
 * нём нет, это проверяет `OwnGameCommand`), его части в одинарных кавычках,
 * аргументы — как написал админ (в них бывают кавычки и переменные).
 */
export const runScript = (command: string): string => {
  const trimmed = command.trim();
  const match = /^(\S+)\s*(.*)$/s.exec(trimmed);
  const path = match?.[1];
  if (path === undefined) throw new Error("empty launch command");
  const args = match?.[2] ?? "";
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "" : path.slice(0, slash);
  const file = path.slice(slash + 1);
  const cd =
    dir === ""
      ? `"$(dirname "$0")"`
      : SAFE_WORD.test(dir)
        ? `"$(dirname "$0")/${dir}"`
        : `"$(dirname "$0")"/${quote(dir)}`;
  const exec = ["exec", `./${quote(file)}`, ...(args === "" ? [] : [args])];
  return `#!/bin/sh\ncd ${cd} && ${exec.join(" ")} "$@"\n`;
};
