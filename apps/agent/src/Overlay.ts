// Запись контейнера попадает только в upper; lower — чистый клиент Steam и
// общая библиотека. Тома собирает dockerd (`local`, `type=overlay`), sudo не нужен.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { Effect, Option, Schema } from "effect";
import type { SharedMount } from "@cg/rpc";
import { AgentConfig, type AgentConfigValues } from "./config";
import { DockerClient, type DockerError } from "./DockerClient";
import { helperSpec, runHelper } from "./Helper";
import { isValidId } from "./ids";
import { PREFIX_LABEL, type PrefixLayers } from "./prefixCache";
import { sharedPath } from "./SharedLibrary";
import {
  localSteamapps,
  type ToolsLayers,
  toolsLabels,
  toolsLower,
} from "./toolsSlots";

export class OverlayError extends Schema.TaggedError<OverlayError>()(
  "OverlayError",
  {
    operation: Schema.String,
    message: Schema.String,
  },
) {}

export interface Layer {
  /** Имя тома: `<prefix>-<id>-client|apps`. */
  readonly volume: string;
  /** Стопка нижних слоёв, верхний первым (как в `lowerdir=`). */
  readonly lower: ReadonlyArray<string>;
  readonly upper: string;
  readonly work: string;
  /** Только слоям, чей upper после не нужен и читается лишь через overlay: в нём бывают одни метаданные. */
  readonly metacopy: boolean;
}

export interface ScratchDir {
  /** Bind помощника очистки. */
  readonly root: string;
  readonly dir: string;
}

export interface Overlays {
  readonly id: string;
  readonly prefix: string;
  /** По ним агент находит осиротевшие тома. */
  readonly labels: Readonly<Record<string, string>>;
  readonly scratch: ReadonlyArray<ScratchDir>;
  readonly client: Layer;
  readonly apps: Layer;
}

/**
 * Имя с точкой не проходит `isValidId`, поэтому уборка слоёв сессий в
 * `SCRATCH_DIR` его не видит; убирает его только Installer.
 */
export const INSTALL_CLIENT_DIR = ".install";

export const STEAM_DIR = "/home/ubuntu/.local/share/Steam";
export const STEAMAPPS_DIR = `${STEAM_DIR}/steamapps`;

/**
 * Неверные `id`/`prefix` — исключение, ошибка вызывающего: из них строятся
 * каталоги, которые `cleanup` удаляет от root.
 */
export const layers = (
  config: AgentConfigValues,
  options: {
    readonly roots: { readonly client: string; readonly apps: string };
    readonly prefix: string;
    readonly id: string;
    readonly labels: Readonly<Record<string, string>>;
    /** upper слоя `apps` переносится в библиотеку. */
    readonly keepsApps: boolean;
    /** Нет — только локальная библиотека. */
    readonly appsLower?: ReadonlyArray<string>;
  },
): Overlays => {
  if (!isValidId(options.id))
    throw new Error(`invalid overlay id: ${JSON.stringify(options.id)}`);
  if (!isValidId(options.prefix))
    throw new Error(
      `invalid overlay prefix: ${JSON.stringify(options.prefix)}`,
    );
  const layer = (
    name: "client" | "apps",
    lower: ReadonlyArray<string>,
  ): Layer => {
    const dir = join(options.roots[name], options.id);
    return {
      volume: `${options.prefix}-${options.id}-${name}`,
      lower,
      upper: join(dir, name, "upper"),
      work: join(dir, name, "work"),
      metacopy: name === "client" || !options.keepsApps,
    };
  };
  const scratch: Array<ScratchDir> = [];
  for (const root of [options.roots.client, options.roots.apps])
    if (!scratch.some((entry) => entry.root === root))
      scratch.push({ root, dir: join(root, options.id) });
  return {
    id: options.id,
    prefix: options.prefix,
    labels: options.labels,
    scratch,
    client: layer("client", [config.steamClientDir]),
    apps: layer("apps", options.appsLower ?? [localSteamapps(config)]),
  };
};

/**
 * `SCRATCH_DIR` — NVMe. С `shared` над локальной библиотекой лежат версия игры,
 * шаблон префикса и рантаймы из хранилища: файлы игры важнее локальных. Шаблон
 * собран под конкретную сборку Proton; с другой сборкой (или неизвестной)
 * префикс создаёт Steam. `tools` — свежие Proton и рантаймы с NVMe: выше обеих
 * библиотек, иначе видна была бы их старая копия. `prefix` — копия шаблона с NVMe, поверх всего.
 */
export const sessionLayers = (
  config: AgentConfigValues,
  sessionId: string,
  shared?: SharedMount,
  localProtonBuild?: string,
  tools?: ToolsLayers,
  prefix?: PrefixLayers,
) =>
  layers(config, {
    roots: { client: config.scratchDir, apps: config.scratchDir },
    prefix: "cg-s",
    id: sessionId,
    labels: {
      "cg.session": sessionId,
      ...toolsLabels(tools),
      ...(prefix === undefined ? {} : { [PREFIX_LABEL]: prefix.entry }),
    },
    keepsApps: false,
    appsLower: [
      ...(prefix === undefined ? [] : [prefix.top, prefix.mask]),
      ...(shared === undefined ? [] : [sharedPath(config, shared.version)]),
      ...(shared?.prefix !== undefined &&
      localProtonBuild !== undefined &&
      shared.prefix.protonBuild === localProtonBuild
        ? [sharedPath(config, shared.prefix.path)]
        : []),
      ...toolsLower(tools),
      ...(shared?.runtimes ?? []).map((runtime) => sharedPath(config, runtime)),
      localSteamapps(config),
    ],
  });

/**
 * Клиент — на NVMe: pressure-vessel при старте копирует в upper ~300 МБ
 * рантайма мелкими файлами с fsync, на RAID это часы. `apps` — на ФС библиотеки
 * (готовая игра переносится `rename`). `volatile` и там: с fsync на каждый файл
 * Steam обновлял бы рантайм Proton на RAID минуты. Поэтому перед переносом в
 * библиотеку обязателен `syncApps`.
 * Без `INSTALL_SCRATCH_DIR` бросает: `agentConfig` требует его для роли gamestore.
 * `runtimes` из хранилища — под локальной библиотекой: Steam их не докачивает,
 * а то, что он скачает, ляжет в upper.
 */
export const installLayers = (
  config: AgentConfigValues,
  jobId: string,
  runtimes: ReadonlyArray<string> = [],
  tools?: ToolsLayers,
) =>
  layers(config, {
    roots: {
      client: join(config.scratchDir, INSTALL_CLIENT_DIR),
      apps: Option.getOrThrowWith(
        config.installScratchDir,
        () => new Error("INSTALL_SCRATCH_DIR is not set"),
      ),
    },
    prefix: "cg-i",
    id: jobId,
    labels: { "cg.install": jobId, ...toolsLabels(tools) },
    keepsApps: true,
    appsLower: [
      ...toolsLower(tools),
      localSteamapps(config),
      ...runtimes.map((runtime) => sharedPath(config, runtime)),
    ],
  });

export const mountsFor = (overlays: Overlays) => [
  { volume: overlays.client.volume, target: STEAM_DIR },
  { volume: overlays.apps.volume, target: STEAMAPPS_DIR },
];

const fromDocker = (operation: string) => (error: DockerError) =>
  new OverlayError({ operation, message: error.message });

/** Каталоги создаёт агент (uid 1000) — тот же владелец, что у процессов контейнера. */
export const prepare = (overlays: Overlays) =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const one = (layer: Layer) =>
      Effect.try({
        try: () => {
          mkdirSync(layer.upper, { recursive: true });
          mkdirSync(layer.work, { recursive: true });
        },
        catch: (cause) =>
          new OverlayError({ operation: "mkdir", message: String(cause) }),
      }).pipe(
        Effect.andThen(
          docker
            .createVolume({
              name: layer.volume,
              labels: overlays.labels,
              overlay: {
                lower: layer.lower,
                upper: layer.upper,
                work: layer.work,
                volatile: true,
                metacopy: layer.metacopy,
              },
            })
            .pipe(Effect.mapError(fromDocker("createVolume"))),
        ),
      );
    yield* Effect.all([one(overlays.client), one(overlays.apps)], {
      concurrency: 2,
      discard: true,
    });
  });

/** `rm -rf` от root — только ровно `<root>/<id>`. */
const ownDir = (overlays: Overlays) =>
  isValidId(overlays.id) &&
  isValidId(overlays.prefix) &&
  overlays.scratch.length > 0 &&
  overlays.scratch.every(
    ({ root, dir }) =>
      root.startsWith("/") && root !== "/" && dir === join(root, overlays.id),
  )
    ? Effect.void
    : Effect.fail(
        new OverlayError({
          operation: "cleanup",
          message: `refusing to clean ${JSON.stringify(overlays.scratch.map((entry) => entry.dir))}`,
        }),
      );

/**
 * Контейнер с этими томами должен быть уже удалён (иначе 409). После успеха
 * overlay размонтирован — upper можно читать и менять.
 */
export const removeVolumes = (overlays: Overlays) =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    for (const layer of [overlays.client, overlays.apps])
      yield* docker
        .removeVolume(layer.volume)
        .pipe(Effect.mapError(fromDocker("removeVolume")));
  });

/**
 * Помощником от root: `work/work` ядро создаёт от root с правами 000, агенту
 * (uid 1000) его не удалить. Монтируются корни целиком: точку монтирования
 * `rm` не удалил бы.
 */
export const removeScratch = (overlays: Overlays) =>
  Effect.gen(function* () {
    yield* ownDir(overlays);
    const config = yield* AgentConfig;
    const present = overlays.scratch.filter(({ dir }) => existsSync(dir));
    if (present.length === 0) return;
    yield* runHelper(
      helperSpec(config, {
        name: `${overlays.prefix}-${overlays.id}-cleanup`,
        kind: "cleanup",
        user: "0",
        entrypoint: ["rm", "-rf", ...present.map(({ dir }) => dir)],
        binds: present.map(({ root }) => `${root}:${root}`),
      }),
      Effect.void,
    ).pipe(Effect.mapError(fromDocker("removeScratch")));
  });

export const holdName = (overlays: Overlays) =>
  `${overlays.prefix}-${overlays.id}-hold`;

/**
 * Держит тома слоёв смонтированными до закрытия scope: помощник `sleep`
 * монтирует их первым, а `local` монтирует том один раз, пока его держит хоть
 * один контейнер. Нужен до старта контейнера с `volatile`-слоями: каждое
 * монтирование такого тома (в том числе `putArchive`/`getArchive` в ещё не
 * запущенный контейнер) оставляет метку ядра `incompat`, и следующее падает с
 * `invalid argument`. Закрывать scope — после `docker start`: тогда тома
 * держит уже сам контейнер.
 */
export const holdVolumes = (overlays: Overlays) =>
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    const docker = yield* DockerClient;
    const name = holdName(overlays);
    yield* Effect.acquireRelease(
      docker.remove(name).pipe(
        Effect.andThen(
          docker.create(
            helperSpec(config, {
              name,
              kind: "hold",
              user: "1000",
              entrypoint: ["sleep", "infinity"],
              mounts: mountsFor(overlays),
            }),
          ),
        ),
      ),
      () =>
        docker.remove(name).pipe(
          Effect.catchTag("DockerError", (error) =>
            Effect.logWarning("Removing helper container failed", {
              name,
              error: error.message,
            }),
          ),
        ),
    );
    yield* docker.start(name);
  }).pipe(Effect.mapError(fromDocker("holdVolumes")));

/**
 * Чтобы снова смонтировать слои оставленного контейнера (`profile-unsaved`):
 * `sync` ФС scratch (без fsync `volatile` upper мог быть ещё не на диске) и
 * удаление меток ядра `incompat` (с ними `docker start` падает с `invalid
 * argument`). Контейнер должен быть остановлен, тома — размонтированы.
 */
export const unmarkVolatile = (overlays: Overlays) =>
  Effect.gen(function* () {
    yield* ownDir(overlays);
    const config = yield* AgentConfig;
    const present = overlays.scratch.filter(({ dir }) => existsSync(dir));
    const markers = [overlays.client, overlays.apps].map((layer) =>
      join(layer.work, "work", "incompat"),
    );
    const first = present[0];
    if (first === undefined) return;
    yield* runHelper(
      helperSpec(config, {
        name: `${overlays.prefix}-${overlays.id}-unmark`,
        kind: "unmark",
        user: "0",
        // `sync -f` — по одному каталогу: слои сессии лежат на одной ФС.
        entrypoint: [
          "sh",
          "-c",
          'sync -f "$1" && shift && rm -rf -- "$@"',
          "unmark",
          first.dir,
          ...markers,
        ],
        binds: present.map(({ root }) => `${root}:${root}`),
      }),
      Effect.void,
    ).pipe(Effect.mapError(fromDocker("unmarkVolatile")));
  });

/**
 * Сбрасывает на диск каталог перед переносом в библиотеку: слой `apps` — `volatile`, и без
 * этого после сбоя хоста там оказались бы битые файлы. Тома уже убраны. `sync -f` пишет всю ФС
 * библиотеки, на RAID это десятки секунд: без нужды не вызывать.
 */
export const syncApps = (
  overlays: Overlays,
  dir: string = overlays.apps.upper,
) =>
  Effect.gen(function* () {
    yield* ownDir(overlays);
    const config = yield* AgentConfig;
    yield* runHelper(
      helperSpec(config, {
        name: `${overlays.prefix}-${overlays.id}-sync`,
        kind: "sync",
        user: "1000",
        entrypoint: ["sync", "-f", dir],
        binds: [`${dir}:${dir}:ro`],
      }),
      Effect.void,
    ).pipe(Effect.mapError(fromDocker("syncApps")));
  });

/** Каталоги проверяются до любых вызовов. */
export const cleanup = (overlays: Overlays) =>
  Effect.gen(function* () {
    yield* ownDir(overlays);
    yield* removeVolumes(overlays);
    yield* removeScratch(overlays);
  });
