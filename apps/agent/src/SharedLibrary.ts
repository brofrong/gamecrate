// Хранилище смонтировано NFS с `hard`: без сервера любой вызов на его пути
// висит, пока сервер не вернётся. Поэтому проверки здесь только асинхронные и с
// таймаутом — синхронный `existsSync` остановил бы весь агент.
import { lstat, readdir, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { Context, Data, Duration, Effect, Option } from "effect";
import type { AgentConfigValues } from "./config";

/** Кладётся в корень хранилища при ручной подготовке: без него там локальный диск. */
export const SHARED_MARKER = ".cg-library";

export const SHARED_PROBE_TIMEOUT = Duration.seconds(5);

/** Маркер не отвечает дольше таймаута — то же, что маркера нет. */
const markerPresent = (dir: string): Effect.Effect<boolean> =>
  Effect.tryPromise(() => stat(join(dir, SHARED_MARKER))).pipe(
    Effect.timeoutOption(SHARED_PROBE_TIMEOUT),
    Effect.map(Option.isSome),
    Effect.orElseSucceed(() => false),
  );

/** `undefined` — сервер без общего режима: старый оркестратор не знает поля. */
export const sharedStatus = (
  config: AgentConfigValues,
): Effect.Effect<"ready" | "unavailable" | undefined> =>
  Option.match(config.sharedLibraryDir, {
    onNone: () => Effect.succeed(undefined),
    onSome: (dir) =>
      markerPresent(dir).pipe(
        Effect.map((ready) => (ready ? "ready" : "unavailable")),
      ),
  });

/**
 * Пути приходят от оркестратора и уходят в `lowerdir=` и в `rm -rf`: `..` вывел
 * бы из хранилища, а `:`/`,`/пробел разбили бы опцию overlay на чужие каталоги.
 * Нарушение — дефект: оркестратор таких путей не строит.
 */
export const sharedPath = (
  config: AgentConfigValues,
  relative: string,
): string => {
  const root = Option.getOrThrowWith(
    config.sharedLibraryDir,
    () => new Error("SHARED_LIBRARY_DIR is not set"),
  );
  const normalized = posix.normalize(relative).replace(/\/+$/, "");
  if (
    relative === "" ||
    /[,:\s\\]/.test(relative) ||
    posix.isAbsolute(relative) ||
    relative.split("/").includes("..") ||
    normalized === "." ||
    normalized === ""
  )
    throw new Error(`invalid shared library path: ${JSON.stringify(relative)}`);
  return join(root, normalized);
};

/**
 * Записи в хранилище — от uid/gid игрока контейнеров: при `root_squash` root
 * агента там никто, а файлы должны принадлежать тому же 1000, что в сессиях.
 */
export const asGameUser = (
  argv: ReadonlyArray<string>,
): ReadonlyArray<string> => [
  "setpriv",
  "--reuid=1000",
  "--regid=1000",
  "--clear-groups",
  "--",
  ...argv,
];

export class ShareError extends Data.TaggedError("ShareError")<{
  readonly message: string;
  /** Код ошибки ФС (`ENOTDIR`, `ESTALE`…), если он есть. */
  readonly code?: string;
}> {}

export interface ShareCommandShape {
  /** Запись в хранилище отдельным процессом; ненулевой код выхода — ошибка. */
  readonly run: (
    argv: ReadonlyArray<string>,
  ) => Effect.Effect<void, ShareError>;
  readonly exists: (path: string) => Effect.Effect<boolean, ShareError>;
  /** Имена в каталоге; нет каталога — пусто. */
  readonly list: (
    path: string,
  ) => Effect.Effect<ReadonlyArray<string>, ShareError>;
  /** `treeBytes` по хранилищу — асинхронно. */
  readonly treeBytes: (path: string) => Effect.Effect<number, ShareError>;
}

const shareError = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return new ShareError({
    message: error instanceof Error ? error.message : String(error),
    ...(typeof code === "string" && { code }),
  });
};

/**
 * Агент в compose — уже uid 1000 без прав на `setgroups`: там `setpriv
 * --clear-groups` упал бы с EPERM, а файлы и так получат владельца 1000.
 */
const asWriter = (argv: ReadonlyArray<string>) =>
  process.getuid?.() === 0 ? asGameUser(argv) : argv;

const spawnShare = (argv: ReadonlyArray<string>) =>
  Effect.tryPromise({
    try: async (signal) => {
      const proc = Bun.spawn([...asWriter(argv)], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
        signal,
      });
      const [code, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stderr).text(),
      ]);
      if (code !== 0)
        throw new Error(
          `${argv[0]} exited with ${code}: ${stderr.trim().slice(-500)}`,
        );
    },
    catch: shareError,
  });

const existsShared = (path: string) =>
  Effect.tryPromise({
    try: () => lstat(path),
    catch: (error) => error,
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      (error as { code?: unknown }).code === "ENOENT"
        ? Effect.succeed(false)
        : Effect.fail(shareError(error)),
    ),
    Effect.timeoutOrElse({
      duration: SHARED_PROBE_TIMEOUT,
      orElse: () =>
        Effect.fail(new ShareError({ message: `stat timed out: ${path}` })),
    }),
  );

const listShared = (path: string) =>
  Effect.tryPromise({
    try: () => readdir(path),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      (error as { code?: unknown }).code === "ENOENT"
        ? Effect.succeed([])
        : Effect.fail(shareError(error)),
    ),
    Effect.timeoutOrElse({
      duration: SHARED_PROBE_TIMEOUT,
      orElse: () =>
        Effect.fail(new ShareError({ message: `readdir timed out: ${path}` })),
    }),
  );

const treeBytesShared = (path: string) =>
  Effect.tryPromise({
    try: async () => {
      const walk = async (dir: string): Promise<number> => {
        let total = 0;
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) total += await walk(full);
          else if (entry.isFile()) total += (await lstat(full)).size;
        }
        return total;
      };
      const top = await lstat(path);
      if (top.isDirectory()) return walk(path);
      return top.isFile() ? top.size : 0;
    },
    catch: shareError,
  });

/** Подменяют только тесты: там хранилище — локальный каталог, а команды синхронные. */
export const ShareCommand = Context.Reference<ShareCommandShape>(
  "@cg/agent/ShareCommand",
  {
    defaultValue: () => ({
      run: spawnShare,
      exists: existsShared,
      list: listShared,
      treeBytes: treeBytesShared,
    }),
  },
);
