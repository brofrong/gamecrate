// Файлы Steam пишутся в дом созданного, ещё не запущенного контейнера одним
// `putArchive` с правами и владельцем, которых ждёт клиент Steam.
import type { SteamLoginSeed } from "@cg/rpc";
import { Clock, Data, Effect, Redacted } from "effect";
import { DockerClient, DockerError, isGone } from "../DockerClient";
import { extractSingleFile, filesTar, ProfileCorrupt } from "../profile/codec";
import { HOME_DIR } from "../profile/HomeProfile";
import { applyLoginSeed, clearLogin, LOGIN_FILES } from "./loginSeed";
import { formatVdf, getPath, parseVdf, setPath, type VdfNode } from "./vdf";

/** В `message` только коды и пути Docker и причины повреждения архива: ни токена, ни имени аккаунта. */
export class SeedError extends Data.TaggedError("SeedError")<{
  readonly message: string;
}> {}

/** Docker отдаёт файл в tar под одним basename. */
const entryName = (relPath: string) =>
  relPath.slice(relPath.lastIndexOf("/") + 1);

/** Каталоги-родители файлов входа; права — как у профиля. */
const PARENT_DIRS = [
  ".local",
  ".local/share",
  ".local/share/Steam",
  ".local/share/Steam/config",
  ".steam",
] as const;

/** Пользователь `ubuntu` в контейнере. */
const OWNER = { uid: 1000, gid: 1000 } as const;

type LoginFile = keyof typeof LOGIN_FILES;

/** Без содержимого файлов в сообщении. */
const toSeedError = (error: DockerError | ProfileCorrupt): SeedError =>
  error._tag === "DockerError"
    ? new SeedError({
        message: `${error.operation} failed${
          error.status === undefined ? "" : ` (${error.status})`
        }: ${error.message}`,
      })
    : new SeedError({
        message: `unexpected file content: ${error.reason}`,
      });

/** Нет файла — `undefined`. */
export const readHomeFile = (container: string, relPath: string) =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    return yield* docker.getArchive(container, `${HOME_DIR}/${relPath}`).pipe(
      Effect.map((tar): Uint8Array | undefined => tar),
      Effect.catchIf(isGone, () => Effect.succeed(undefined)),
      Effect.flatMap((tar) =>
        tar === undefined
          ? Effect.succeed(undefined)
          : extractSingleFile(tar, entryName(relPath)).pipe(
              Effect.map((bytes) => new TextDecoder().decode(bytes)),
            ),
      ),
    );
  });

/** Неразборный файл попадает и в `current`, и в `unreadable`; в лог — имя файла, не содержимое. */
const readLoginFiles = (
  container: string,
): Effect.Effect<
  {
    readonly current: Partial<Record<LoginFile, string>>;
    readonly unreadable: ReadonlySet<LoginFile>;
  },
  SeedError,
  DockerClient
> =>
  Effect.gen(function* () {
    const keys = Object.keys(LOGIN_FILES) as Array<LoginFile>;
    const current: Partial<Record<LoginFile, string>> = {};
    const unreadable = new Set<LoginFile>();
    for (const key of keys) {
      const text = yield* readHomeFile(container, LOGIN_FILES[key]);
      if (text === undefined) continue;
      current[key] = text;
      if (parseVdf(text) === undefined) {
        unreadable.add(key);
        yield* Effect.logWarning("Steam login file unreadable", { file: key });
      }
    }
    return { current, unreadable };
  }).pipe(Effect.mapError(toSeedError));

/**
 * Вход Steam в доме контейнера: обновлённый токен Steam пишет в этот же файл и без нового
 * токена его не трогает. Нет файла — `undefined`.
 */
export const readSteamLogin = (
  container: string,
): Effect.Effect<
  Redacted.Redacted<string> | undefined,
  SeedError,
  DockerClient
> =>
  readHomeFile(container, LOGIN_FILES.localVdf).pipe(
    Effect.map((text) =>
      text === undefined ? undefined : Redacted.make(text),
    ),
    Effect.mapError(toSeedError),
  );

/** Нечитаемый `config.vdf` в архив не попадает: в нём и прочие настройки клиента. */
export const seedSteamLogin = (options: {
  readonly container: string;
  readonly seed: SteamLoginSeed;
}): Effect.Effect<void, SeedError, DockerClient> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const { current, unreadable } = yield* readLoginFiles(options.container);

    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const files = applyLoginSeed(
      current,
      {
        accountName: Redacted.value(options.seed.accountName),
        steamId: options.seed.steamId,
        token: Redacted.value(options.seed.refreshToken),
      },
      now,
    );

    const keys = Object.keys(LOGIN_FILES) as Array<LoginFile>;
    const encoder = new TextEncoder();
    const tar = filesTar(
      [
        ...PARENT_DIRS.map((path) => ({ path, mode: 0o700 })),
        ...keys
          .filter((key) => !(key === "config" && unreadable.has(key)))
          .map((key) => ({
            path: LOGIN_FILES[key],
            data: encoder.encode(files[key]),
            mode: 0o600,
          })),
      ],
      { ...OWNER, mtime: now },
    );
    yield* docker
      .putArchive(options.container, HOME_DIR, tar)
      .pipe(Effect.mapError(toSeedError));
  });

export const clearSteamLogin = (options: {
  readonly container: string;
}): Effect.Effect<void, SeedError, DockerClient> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const { current } = yield* readLoginFiles(options.container);
    const cleared = Object.entries(clearLogin(current)) as Array<
      [LoginFile, string]
    >;
    if (cleared.length === 0) return;

    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const encoder = new TextEncoder();
    const tar = filesTar(
      [
        ...PARENT_DIRS.map((path) => ({ path, mode: 0o700 })),
        ...cleared.map(([key, text]) => ({
          path: LOGIN_FILES[key],
          data: encoder.encode(text),
          mode: 0o600,
        })),
      ],
      { ...OWNER, mtime: now },
    );
    yield* docker
      .putArchive(options.container, HOME_DIR, tar)
      .pipe(Effect.mapError(toSeedError));
  });

/** Обёртка процесса игры в образе сессии: пишет код выхода игры в `/tmp/cg-game-exit`. */
export const GAME_EXIT_WRAPPER = "/usr/local/bin/cg-game-exit";
const WRAPPER_PREFIX = `${GAME_EXIT_WRAPPER} `;
const COMMAND = "%command%";

/**
 * Параметры игрока без `%command%` Steam дописывает в конец команды, поэтому
 * они идут после `%command%`. Уже обёрнутые (прошлое снятие не удалось) — как есть.
 */
export const wrapLaunchOptions = (original: string | undefined): string => {
  const options = original ?? "";
  if (options.startsWith(WRAPPER_PREFIX)) return options;
  if (options.includes(COMMAND)) return `${WRAPPER_PREFIX}${options}`;
  return options === ""
    ? `${WRAPPER_PREFIX}${COMMAND}`
    : `${WRAPPER_PREFIX}${COMMAND} ${options}`;
};

/**
 * Без обёртки — `undefined` (трогать нечего). Памяти о записанном нет (переживает
 * перезапуск агента), поэтому `%command% -x` вернётся как `-x`: для Steam это то же.
 */
export const unwrapLaunchOptions = (value: string): string | undefined => {
  if (!value.startsWith(WRAPPER_PREFIX)) return undefined;
  const rest = value.slice(WRAPPER_PREFIX.length);
  if (rest === COMMAND) return "";
  const tail = rest.startsWith(`${COMMAND} `)
    ? rest.slice(COMMAND.length + 1)
    : undefined;
  return tail !== undefined && !tail.includes(COMMAND) ? tail : rest;
};

/** SteamID64 − база = номер аккаунта (каталог `userdata/<accountId>`). */
export const STEAM_ID64_BASE = 76561197960265728n;

export const USERDATA_DIR = ".local/share/Steam/userdata";
const USERDATA_PARENTS = [
  ".local",
  ".local/share",
  ".local/share/Steam",
  USERDATA_DIR,
] as const;
export const localConfigPath = (accountId: string) =>
  `${USERDATA_DIR}/${accountId}/config/localconfig.vdf`;
const launchOptionsPath = (appId: number) => [
  "UserLocalConfigStore",
  "Software",
  "Valve",
  "Steam",
  "apps",
  String(appId),
  "LaunchOptions",
];

export const accountIds = (container: string) =>
  Effect.gen(function* () {
    const text = yield* readHomeFile(container, LOGIN_FILES.loginUsers);
    const users = getPath(text === undefined ? undefined : parseVdf(text), [
      "users",
    ]);
    if (users === undefined || typeof users === "string") return [];
    return users
      .map((user) => user.key)
      .filter((steamId) => /^\d{17}$/.test(steamId))
      .map((steamId) => BigInt(steamId) - STEAM_ID64_BASE)
      .filter((id) => id > 0n && id < 2n ** 32n)
      .map(String);
  });

type Change = (tree: ReadonlyArray<VdfNode>) => ReadonlyArray<VdfNode>;

/** `change` возвращает `undefined` — параметры запуска не трогать. */
const changeLaunchOptions =
  (
    appId: number,
    change: (current: string | undefined) => string | undefined,
  ): Change =>
  (tree) => {
    const path = launchOptionsPath(appId);
    const current = getPath(tree, path);
    const next = change(typeof current === "string" ? current : undefined);
    return next === undefined ? tree : setPath(tree, path, next);
  };

const TIPS_PATH = ["UserLocalConfigStore", "WebStorage"] as const;
const TIPS_SEEN = "Deck_ConfiguratorInterstitialsVersionSeen_";
const TIPS_CHECKBOX = "Deck_ConfiguratorInterstitialsCheckbox_";
const TIPS_APPS = "Deck_ConfiguratorInterstitialApps_";
/** Steam снова покажет подсказку, если её версия больше записанной. */
const TIPS_VERSION = "1000";
const TIPS_ONCE = [
  "Intro",
  "NonVerifiedGame",
  "Gyro",
  "ExternalControllersAndSIAPI",
  "IntroToActionSets",
  "IntroToSteamInputGames",
];
const TIPS_PER_GAME = [
  "AppTextInputDoesNotAutomaticallyInvokesKeyboard",
  "AppLauncherInteractionIssues",
  "AppHasSmallText",
  "GamepadRecommended",
];

/**
 * Окна с советами о геймпаде останавливают запуск, пока игрок не нажмёт кнопку на экране, который
 * ещё не открыл. «Нужен геймпад» и «нужен шлем VR» Steam показывает всегда.
 */
const hideTips: Change = (tree) => {
  const stored = getPath(tree, TIPS_PATH);
  const nodes = typeof stored === "object" ? stored : [];
  const wanted = [
    ...[...TIPS_ONCE, ...TIPS_PER_GAME].map(
      (tip) => [TIPS_SEEN + tip, TIPS_VERSION] as const,
    ),
    ...TIPS_PER_GAME.flatMap((tip) => [
      [TIPS_CHECKBOX + tip, "1"] as const,
      // Без списка игр Steam не смотрит и на галочку.
      [TIPS_APPS + tip, getPath(nodes, [TIPS_APPS + tip]) ?? "[]"] as const,
    ]),
  ];
  const missing = wanted.filter(
    ([key, value]) => getPath(nodes, [key]) !== value,
  );
  return missing.reduce(
    (next, [key, value]) => setPath(next, [...TIPS_PATH, key], value),
    tree,
  );
};

/** То же дерево — файл не трогать. Нечитаемый файл не переписывается. */
const updateLocalConfig = (
  container: string,
  change: Change,
): Effect.Effect<void, SeedError, DockerClient> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const changed: Array<{
      readonly accountId: string;
      readonly text: string;
    }> = [];
    for (const accountId of yield* accountIds(container)) {
      const text = yield* readHomeFile(container, localConfigPath(accountId));
      const tree = text === undefined ? [] : parseVdf(text);
      if (tree === undefined) {
        yield* Effect.logWarning("Steam localconfig.vdf unreadable", {
          accountId,
        });
        continue;
      }
      const next = change(tree);
      if (next !== tree) changed.push({ accountId, text: formatVdf(next) });
    }
    if (changed.length === 0) return;

    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const encoder = new TextEncoder();
    const tar = filesTar(
      [
        ...USERDATA_PARENTS.map((path) => ({ path, mode: 0o700 })),
        ...changed.flatMap(({ accountId, text }) => [
          { path: `${USERDATA_DIR}/${accountId}`, mode: 0o700 },
          { path: `${USERDATA_DIR}/${accountId}/config`, mode: 0o700 },
          {
            path: localConfigPath(accountId),
            data: encoder.encode(text),
            mode: 0o600,
          },
        ]),
      ],
      { ...OWNER, mtime: now },
    );
    yield* docker.putArchive(container, HOME_DIR, tar);
  }).pipe(Effect.mapError(toSeedError));

/**
 * Обёртку снимает `clearLaunchOptions` перед сохранением профиля. Если в образе
 * обёртки нет, оставшаяся от прошлых сессий снимается: иначе после отката образа
 * Steam не запустил бы игру вовсе.
 */
export const setLaunchOptions = (options: {
  readonly container: string;
  readonly appId: number;
}): Effect.Effect<void, SeedError, DockerClient> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const inImage = yield* docker
      .archiveSize(options.container, GAME_EXIT_WRAPPER)
      .pipe(
        Effect.as(true),
        Effect.catchIf(isGone, () => Effect.succeed(false)),
        Effect.mapError(toSeedError),
      );
    if (!inImage) {
      yield* Effect.logWarning("Session image has no cg-game-exit", {
        container: options.container,
      });
      return yield* updateLocalConfig(
        options.container,
        changeLaunchOptions(options.appId, (current) =>
          current === undefined ? undefined : unwrapLaunchOptions(current),
        ),
      );
    }
    const wrap = changeLaunchOptions(options.appId, (current) => {
      const wrapped = wrapLaunchOptions(current);
      return wrapped === current ? undefined : wrapped;
    });
    yield* updateLocalConfig(options.container, (tree) => hideTips(wrap(tree)));
  });

/** Вызывается при закрытом Steam: обёртка не должна попасть в профиль игрока. */
export const clearLaunchOptions = (options: {
  readonly container: string;
  readonly appId: number;
}): Effect.Effect<void, SeedError, DockerClient> =>
  updateLocalConfig(
    options.container,
    changeLaunchOptions(options.appId, (current) =>
      current === undefined ? undefined : unwrapLaunchOptions(current),
    ),
  );

/** То же содержимое не переписывается. */
const updateConfig = (
  container: string,
  change: Change,
): Effect.Effect<void, SeedError, DockerClient> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const text = yield* readHomeFile(container, LOGIN_FILES.config);
    const tree = text === undefined ? [] : parseVdf(text);
    if (tree === undefined) {
      yield* Effect.logWarning("Steam config.vdf unreadable", {
        file: "config",
      });
      return;
    }
    const changed = change(tree);
    const next = formatVdf(changed);
    if (changed === tree || next === text) return;

    const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);
    const encoder = new TextEncoder();
    const tar = filesTar(
      [
        ...PARENT_DIRS.map((path) => ({ path, mode: 0o700 })),
        {
          path: LOGIN_FILES.config,
          data: encoder.encode(next),
          mode: 0o600,
        },
      ],
      { ...OWNER, mtime: now },
    );
    yield* docker.putArchive(container, HOME_DIR, tar);
  }).pipe(Effect.mapError(toSeedError));

const COMPAT_TOOLS_PATH = [
  "InstallConfigStore",
  "Software",
  "Valve",
  "Steam",
  "CompatToolMapping",
] as const;
const WINDOWS_TOOL = "proton_experimental";

/**
 * `use` — Steam ставит и запускает версию игры для Windows. Без `use` прежняя запись снимается:
 * профиль общий для серверов, и там, где стоит версия для Linux, Steam скачал бы игру заново
 * прямо перед запуском. Инструмент, который выбрал сам игрок, остаётся.
 */
export const seedWindowsVersion = (options: {
  readonly container: string;
  readonly appId: number;
  readonly use: boolean;
}): Effect.Effect<void, SeedError, DockerClient> =>
  updateConfig(options.container, (tree) => {
    const key = String(options.appId);
    const tools = getPath(tree, COMPAT_TOOLS_PATH);
    const nodes = typeof tools === "object" ? tools : [];
    const chosen = getPath(nodes, [key, "name"]);
    if (chosen !== undefined && chosen !== "" && chosen !== WINDOWS_TOOL)
      return tree;
    if (!options.use)
      return chosen === undefined
        ? tree
        : setPath(
            tree,
            COMPAT_TOOLS_PATH,
            nodes.filter((node) => node.key !== key),
          );
    return setPath(
      tree,
      [...COMPAT_TOOLS_PATH, key],
      [
        { key: "name", value: WINDOWS_TOOL },
        { key: "config", value: "" },
        // Как у выбора в свойствах игры: важнее умолчаний Steam.
        { key: "priority", value: "250" },
      ],
    );
  });

/** `config.vdf` общий для клиента, а не профиль пользователя. */
const SHADER_CACHE_PATH = [
  "InstallConfigStore",
  "Software",
  "Valve",
  "Steam",
  "ShaderCacheManager",
] as const;

/** Запись этой же сборки не трогаем: в ней могут быть настоящие хеши. */
const withKnownProton = (
  tree: ReadonlyArray<VdfNode>,
  proton: { readonly appId: number; readonly buildId: string } | undefined,
): ReadonlyArray<VdfNode> => {
  if (proton === undefined) return tree;
  const path = [
    ...SHADER_CACHE_PATH,
    "CompatToolBucketHashes",
    String(proton.appId),
  ];
  const known = getPath(tree, path);
  return typeof known === "string" && known.startsWith(`${proton.buildId};`)
    ? tree
    : setPath(tree, path, `${proton.buildId};`);
};

/**
 * Убирает блокирующее окно «Processing Vulkan shaders … Skip» при старте игры.
 * Без ключа `DisableShaderCache` предкэш включён; `EnableShaderBackgroundProcessing`
 * без ключа и так выключен, но пишется явно. Слияние через `setPath` сохраняет
 * остальные ключи блока и соседние блоки; неразборный файл не трогаем.
 *
 * `proton` — инструмент, на котором пойдёт игра. Сборку Proton без записи в
 * `CompatToolBucketHashes` Steam опрашивает сам: несколько запусков Proton подряд
 * параллельно со стартом игры, у каждого игрока после каждого обновления. Для
 * предкэша, который всё равно выключен; пустая запись опрос отменяет.
 */
export const disableShaderPreCaching = (options: {
  readonly container: string;
  readonly proton?: { readonly appId: number; readonly buildId: string };
}): Effect.Effect<void, SeedError, DockerClient> =>
  updateConfig(options.container, (tree) =>
    withKnownProton(
      setPath(
        setPath(tree, [...SHADER_CACHE_PATH, "DisableShaderCache"], "1"),
        [...SHADER_CACHE_PATH, "EnableShaderBackgroundProcessing"],
        "0",
      ),
      options.proton,
    ),
  );
