// Хранилище смонтировано NFS с `hard`: без сервера любой вызов на его пути
// висит, пока сервер не вернётся. Поэтому проверки здесь только асинхронные и с
// таймаутом — синхронный `existsSync` остановил бы весь агент.
import { stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { Duration, Effect, Option } from "effect";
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
