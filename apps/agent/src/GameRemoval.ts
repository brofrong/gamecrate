// Игра уходит из `steamapps` через `rename` в корзину `<LIBRARY_DIR>/.trash`: та же
// ФС, мгновенно, и сессии её больше не видят. Корзину потом чистит `fs.rm` от
// uid 1000, а то, что агенту удалить не дали, — помощник от root.
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { LibraryApp } from "@cg/rpc";
import { Data, Effect } from "effect";
import { AgentConfig } from "./config";
import type { DockerClient } from "./DockerClient";
import { helperSpec, runHelper } from "./Helper";
import { getPath, isInstallDir, parseAppManifest, parseVdf } from "./steam/vdf";

export const TRASH_DIR = ".trash";

export const TRASH_HELPER = "cg-delete-game";

export const MANIFEST_FILE = /^appmanifest_([1-9]\d{0,9})\.acf$/;

/**
 * `StateFlags` части чужого приложения: «установлено» (4) и «Shared Only» (64). Steam ставит
 * её ради игры, в чьих `SharedDepots` она названа, отдельным манифестом.
 */
export const SHARED_PART = "68";

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

const readManifest = (path: string) => {
  try {
    return parseAppManifest(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

/** `appid` манифеста должен совпадать с именем файла; битые манифесты пропускаются. */
export const scanLibrary = (steamapps: string): Array<LibraryApp> => {
  let entries;
  try {
    entries = readdirSync(steamapps, { withFileTypes: true });
  } catch {
    return [];
  }
  const apps: Array<LibraryApp> = [];
  for (const entry of entries) {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null || !entry.isFile()) continue;
    const fields = readManifest(join(steamapps, entry.name));
    if (fields === undefined || fields.appid !== match[1]) continue;
    const size = fields.SizeOnDisk;
    apps.push({
      appId: Number(match[1]),
      name: fields.name ?? "",
      sizeBytes:
        size !== undefined && /^\d{1,15}$/.test(size) ? Number(size) : 0,
    });
  }
  return apps.sort((a, b) => a.appId - b.appId);
};

export interface RemovalPlan {
  readonly manifest: string;
  /**
   * Манифесты частей игры и каталоги. `compatdata/<appId>` — шаблон префикса Proton, он не
   * общий между играми.
   */
  readonly dirs: ReadonlyArray<string>;
}

interface LibraryManifest {
  readonly appId: number;
  readonly installDir: string | undefined;
  readonly part: boolean;
  /** Приложения из `SharedDepots`. */
  readonly uses: ReadonlySet<number>;
}

const readLibrary = (steamapps: string): Array<LibraryManifest> =>
  readdirSync(steamapps, { withFileTypes: true }).flatMap((entry) => {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null || !entry.isFile()) return [];
    let text: string;
    try {
      text = readFileSync(join(steamapps, entry.name), "utf8");
    } catch {
      return [];
    }
    const fields = parseAppManifest(text);
    const depots = getPath(parseVdf(text), ["AppState", "SharedDepots"]);
    return [
      {
        appId: Number(match[1]),
        installDir: isInstallDir(fields?.installdir)
          ? fields?.installdir
          : undefined,
        part: fields?.StateFlags === SHARED_PART,
        uses: new Set(
          typeof depots === "object"
            ? depots.map((depot) => Number(depot.value))
            : [],
        ),
      },
    ];
  });

/**
 * Вместе с игрой уходят её части, которые больше никому не нужны. Каталог `common/<installdir>`,
 * на который ссылается остающийся манифест, не трогаем: демки, саундтреки и выделенные сервера
 * Steam нередко ставит в каталог основной игры. Манифеста нет — `undefined`: игры уже нет.
 */
export const planRemoval = (
  steamapps: string,
  appId: number,
): RemovalPlan | undefined => {
  const manifest = join(steamapps, `appmanifest_${appId}.acf`);
  if (lstat(manifest) === undefined) return undefined;
  const library = readLibrary(steamapps);
  const game = library.find((app) => app.appId === appId);
  const others = library.filter((app) => app.appId !== appId);
  const parts = others
    .filter(
      (app) =>
        app.part &&
        game?.uses.has(app.appId) === true &&
        !others.some((other) => other.uses.has(app.appId)),
    )
    .sort((a, b) => a.appId - b.appId);
  const kept = new Set(
    others.filter((app) => !parts.includes(app)).map((app) => app.installDir),
  );
  const installDirs = new Set(
    [game, ...parts].flatMap((app) => app?.installDir ?? []),
  );
  const candidates = [
    ...[...installDirs]
      .filter((dir) => !kept.has(dir))
      .map((dir) => join(steamapps, "common", dir)),
    join(steamapps, "compatdata", String(appId)),
    join(steamapps, "shadercache", String(appId)),
  ];
  return {
    manifest,
    dirs: [
      ...parts.map((app) => join(steamapps, `appmanifest_${app.appId}.acf`)),
      ...candidates.filter((dir) => lstat(dir) !== undefined),
    ],
  };
};

/**
 * Каталог игры стоит на месте манифеста Steam, поэтому запись в корзине
 * называется `app-<stamp>`, а не `<appId>-<stamp>`; так оставлено намеренно.
 * Legendary про общий id не знает; compatdata — общий со Steam ключ по appId.
 */
export const planEgsRemoval = (
  steamapps: string,
  appId: number,
  gameDir: string,
): RemovalPlan => {
  const compat = join(steamapps, "compatdata", String(appId));
  return {
    manifest: gameDir,
    dirs: lstat(compat) !== undefined ? [compat] : [],
  };
};

/**
 * `restored` — перенесённое возвращено, игра на месте. `false` — возврат тоже не
 * удался, манифест остался в корзине, и Steam игру больше не видит.
 */
export class TrashMoveError extends Data.TaggedError("TrashMoveError")<{
  readonly message: string;
  readonly restored: boolean;
}> {}

/**
 * Манифест переносится первым: Steam сразу перестаёт считать игру
 * установленной. При откате он возвращается последним и только если вернулись
 * все каталоги, иначе Steam счёл бы установленной игру без файлов.
 */
export const moveToTrash = (
  plan: RemovalPlan,
  libraryDir: string,
  stamp: string,
  rename: (from: string, to: string) => void = renameSync,
): Array<string> => {
  const trash = join(libraryDir, TRASH_DIR);
  mkdirSync(trash, { recursive: true });
  const appId = MANIFEST_FILE.exec(basename(plan.manifest))?.[1] ?? "app";
  const base = `${appId}-${stamp}`;
  const moved: Array<{ readonly from: string; readonly to: string }> = [];
  let n = 0;
  for (const from of [plan.manifest, ...plan.dirs]) {
    let to = join(trash, base);
    while (lstat(to) !== undefined) to = join(trash, `${base}-${++n}`);
    try {
      rename(from, to);
    } catch (error) {
      const message = removalError(error).message;
      try {
        for (const move of moved.toReversed()) rename(move.to, move.from);
      } catch (rollback) {
        throw new TrashMoveError({
          message: `${message}; restore failed: ${removalError(rollback).message}`,
          restored: false,
        });
      }
      throw new TrashMoveError({ message, restored: true });
    }
    moved.push({ from, to });
  }
  return moved.map((move) => move.to);
};

export class GameRemovalError extends Data.TaggedError("GameRemovalError")<{
  readonly message: string;
}> {}

export const removalError = (error: unknown) =>
  new GameRemovalError({
    message: error instanceof Error ? error.message : String(error),
  });

const codeOf = (error: unknown) =>
  (error as { code?: unknown } | undefined)?.code;

/**
 * `ENOTEMPTY` — тоже отказ в доступе: рекурсивный `fs.rm` Bun 1.4 молча
 * пропускает вложенную запись с `EACCES` и падает уже на `rmdir` её родителя.
 */
const isAccessDenied = (error: unknown) =>
  codeOf(error) === "EACCES" ||
  codeOf(error) === "EPERM" ||
  codeOf(error) === "ENOTEMPTY";

/**
 * `fs.rm` асинхронный: удаление игры на десятки ГБ не должно блокировать event
 * loop агента с живыми сессиями. Помощнику достаточно bind самой корзины: её
 * записи — не точки монтирования.
 */
export const emptyTrash: Effect.Effect<
  void,
  GameRemovalError,
  AgentConfig | DockerClient
> = Effect.gen(function* () {
  const config = yield* AgentConfig;
  const trash = join(config.libraryDir, TRASH_DIR);
  const names = yield* Effect.tryPromise({
    try: () => readdir(trash),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      codeOf(error) === "ENOENT"
        ? Effect.succeed<Array<string>>([])
        : Effect.fail(removalError(error)),
    ),
  );
  const denied: Array<string> = [];
  for (const name of names.sort()) {
    const path = join(trash, name);
    yield* Effect.tryPromise({
      try: () => rm(path, { recursive: true, force: true }),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        isAccessDenied(error)
          ? Effect.sync(() => void denied.push(path))
          : Effect.fail(removalError(error)),
      ),
    );
  }
  if (denied.length === 0) return;
  yield* Effect.logInfo("Removing trash entries as root", { paths: denied });
  yield* runHelper(
    helperSpec(config, {
      name: TRASH_HELPER,
      kind: "delete-game",
      user: "0",
      entrypoint: ["rm", "-rf", ...denied],
      binds: [`${trash}:${trash}`],
    }),
    Effect.void,
  ).pipe(Effect.mapError(removalError));
});
