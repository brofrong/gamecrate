// Профиль восстанавливается в созданный, ещё не запущенный контейнер и
// снимается при остановке. Состав — whitelist скрипта образа `cg-profile-pack`.
import type { ProfileRef, SteamLibrary } from "@cg/rpc";
import { Duration, Effect, Schema } from "effect";
import { AgentConfig } from "../config";
import { DockerClient, DockerError } from "../DockerClient";
import { helperSpec, runHelper } from "../Helper";
import { extractSingleFile, type ProfileCorrupt } from "./codec";
import { ProfileCommitter } from "./ProfileCommitter";
import { ProfileStore } from "./ProfileStore";

export const HOME_DIR = "/home/ubuntu";
/** Куда `cg-profile-pack` пишет архив профиля в контейнере. */
export const PACK_OUTPUT = "/tmp/cg-profile.tar";
const PACK_ENTRY = "cg-profile.tar";
export const PROFILE_PACK = "/usr/local/bin/cg-profile-pack";
/** Прежний образ лишний аргумент пропускает и отдаёт обычный tar. */
const PACK_COMMAND = [PROFILE_PACK, "--gzip"] as const;
export const STEAM_SHUTDOWN = "/usr/local/bin/cg-steam-shutdown";
/** Большой дом (`.config`, сохранения Proton) не укладывается в обычные 60 с запроса. */
export const PACK_TIMEOUT = Duration.minutes(10);

/**
 * Предел сжатого архива; у образа, который не умеет `--gzip`, — обычного. `sealProfile` держит в
 * памяти три его копии, отсюда `mem_limit: 6g` агента в `deploy/compose.worker.yaml`. Больше
 * предела архив не выгружается: сохранение не удаётся (контейнер остаётся, `profile-unsaved`),
 * импорт старого тома — сбой запуска.
 */
export const PROFILE_MAX_BYTES = 1024 * 1024 * 1024;

const MiB = (bytes: number) => (bytes / (1024 * 1024)).toFixed(0);

/** Строка `cg-profile-pack --top`: `<MiB>\t<путь>`. */
const formatTopLine = (line: string) => {
  const [mib, path] = line.split("\t");
  return `${mib} MiB ${path}`;
};

const formatTop = (stdout: string) =>
  stdout.split("\n").filter(Boolean).map(formatTopLine).join(", ");

/** Размер проверяется до выгрузки архива; работает и на остановленном контейнере. */
const checkPackedSize = (container: string) =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const size = yield* docker
      .archiveSize(container, PACK_OUTPUT)
      .pipe(Effect.mapError(failed("size")));
    if (size <= PROFILE_MAX_BYTES) return size;
    const top = yield* docker.exec(container, [PROFILE_PACK, "--top"]).pipe(
      Effect.map(({ exitCode, stdout }) => (exitCode === 0 ? stdout : "")),
      Effect.orElseSucceed(() => ""),
    );
    const largest = formatTop(top);
    return yield* new ProfileError({
      stage: "size",
      message:
        `profile archive is ${size} bytes (${MiB(size)} MiB), limit ${MiB(PROFILE_MAX_BYTES)} MiB` +
        (largest === "" ? "" : `; largest: ${largest}`),
    });
  });

/** Старый том дома: только читается, один раз — для импорта профиля. */
export const legacyVolume = (userId: string) => `cg-home-${userId}`;

/**
 * `stage`: `get`, `import`, `restore` (восстановление); `pack`, `export`, `upload`,
 * `commit` (сохранение); `size` — архив больше `PROFILE_MAX_BYTES` (оба случая).
 */
export class ProfileError extends Schema.TaggedError<ProfileError>()(
  "ProfileError",
  {
    stage: Schema.String,
    message: Schema.String,
  },
) {}

const failed =
  (stage: string) =>
  (error: { readonly message: string }): ProfileError =>
    new ProfileError({ stage, message: error.message });

const unpack = (tar: Uint8Array) =>
  extractSingleFile(tar, PACK_ENTRY).pipe(
    Effect.mapError(
      (error: ProfileCorrupt) =>
        new DockerError({ operation: "getArchive", message: error.reason }),
    ),
  );

/** `empty` — первый вход по QR. */
export type RestoredFrom = "profile" | "legacy" | "empty";

/** Том монтируется read-only и не изменяется. */
export const importLegacy = (options: {
  readonly userId: string;
  readonly helperName: string;
}) =>
  Effect.gen(function* () {
    const config = yield* AgentConfig;
    const docker = yield* DockerClient;
    return yield* runHelper(
      helperSpec(config, {
        name: options.helperName,
        kind: "import",
        user: "1000",
        entrypoint: PACK_COMMAND,
        env: { HOME: HOME_DIR },
        mounts: [
          {
            volume: legacyVolume(options.userId),
            target: HOME_DIR,
            readOnly: true,
          },
        ],
      }),
      checkPackedSize(options.helperName).pipe(
        Effect.andThen(
          docker.getArchive(options.helperName, PACK_OUTPUT, {
            timeout: PACK_TIMEOUT,
          }),
        ),
      ),
    ).pipe(Effect.flatMap(unpack));
  });

export interface FetchedProfile {
  readonly from: RestoredFrom;
  /** Нет — класть в дом нечего (`empty`). */
  readonly tar: Uint8Array | undefined;
}

/**
 * Контейнер не нужен: идёт одновременно с его созданием. Профиля нет — импорт из старого
 * тома, если он есть.
 */
export const fetchProfile = (options: {
  readonly container: string;
  readonly userId: string;
  readonly profile: ProfileRef | null;
}): Effect.Effect<
  FetchedProfile,
  ProfileError,
  AgentConfig | DockerClient | ProfileStore
> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const store = yield* ProfileStore;
    if (options.profile !== null)
      return {
        from: "profile",
        tar: yield* store
          .get(options.profile.objectKey)
          .pipe(Effect.mapError(failed("get"))),
      };
    const legacy = yield* docker
      .volumeExists(legacyVolume(options.userId))
      .pipe(Effect.mapError(failed("import")));
    if (!legacy) return { from: "empty", tar: undefined };
    return {
      from: "legacy",
      tar: yield* importLegacy({
        userId: options.userId,
        helperName: `${options.container}-import`,
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "ProfileError" ? error : failed("import")(error),
        ),
      ),
    };
  });

/** Во время `docker start` нельзя: только до него (под `holdVolumes`) или после. */
export const putProfile = (
  container: string,
  { tar }: FetchedProfile,
): Effect.Effect<void, ProfileError, DockerClient> =>
  tar === undefined
    ? Effect.void
    : Effect.gen(function* () {
        const docker = yield* DockerClient;
        yield* docker
          .putArchive(container, HOME_DIR, tar)
          .pipe(Effect.mapError(failed("restore")));
      });

/** Контейнер создан, но не запущен. */
export const restoreProfile = (options: {
  readonly container: string;
  readonly userId: string;
  readonly profile: ProfileRef | null;
}): Effect.Effect<
  RestoredFrom,
  ProfileError,
  AgentConfig | DockerClient | ProfileStore
> =>
  Effect.gen(function* () {
    const fetched = yield* fetchProfile(options);
    yield* putProfile(options.container, fetched);
    return fetched.from;
  });

/**
 * Steam закрывается штатно до упаковки; сбой закрытия — только предупреждение.
 * Отклонённый коммит (база устарела) — тоже `ProfileError`: прогресс не сохранён,
 * и контейнер сессии нужно оставить, как при любом сбое (`profile-unsaved`).
 */
export const saveProfile = (options: {
  readonly container: string;
  readonly userId: string;
  readonly baseVersion: number | null;
  /** Вход в Steam вписан в этот запуск (`seedSteamLogin`). */
  readonly steamLoginSeeded: boolean;
  /**
   * `SteamLoginSeed.putAt`: по нему оркестратор снимает именно этот вход.
   * Нет — посева не было или вход пришёл без метки.
   */
  readonly steamLoginPutAt?: string;
  /** Есть, только если агент стёр вход в этом запуске (`clearSteamLogin`) по сбросу админом. */
  readonly steamLoginResetAt?: string;
  /** Между закрытием Steam и упаковкой (снять обёртку `cg-game-exit`); сбои обрабатывает сам. */
  readonly beforePack?: Effect.Effect<void, never, DockerClient>;
  /** Коллекции и даты запусков для библиотеки; читаются там же, где `beforePack`. */
  readonly steamLibraries?: Effect.Effect<
    ReadonlyArray<SteamLibrary>,
    never,
    DockerClient
  >;
  /** `false` — сессия своей игры: Steam в ней не запускался. */
  readonly shutdownSteam?: boolean;
  /** Спрашивается после закрытия Steam; `true` — профиль не менялся, сохранять нечего. */
  readonly unchanged?: Effect.Effect<boolean, never, DockerClient>;
}): Effect.Effect<
  void,
  ProfileError,
  DockerClient | ProfileStore | ProfileCommitter
> =>
  Effect.gen(function* () {
    const docker = yield* DockerClient;
    const store = yield* ProfileStore;
    const committer = yield* ProfileCommitter;
    const log = { container: options.container, userId: options.userId };

    if (options.shutdownSteam !== false)
      yield* docker.exec(options.container, [STEAM_SHUTDOWN]).pipe(
        Effect.flatMap(({ exitCode }) =>
          exitCode === 0
            ? Effect.void
            : Effect.logWarning("Steam did not shut down cleanly", {
                ...log,
                exitCode,
              }),
        ),
        Effect.catchTag("DockerError", (error: DockerError) =>
          Effect.logWarning("Steam shutdown failed", {
            ...log,
            error: error.message,
          }),
        ),
      );

    if (options.unchanged !== undefined && (yield* options.unchanged))
      return yield* Effect.logInfo("Profile has not changed, not saved", log);

    if (options.beforePack !== undefined) yield* options.beforePack;
    const steamLibraries =
      options.steamLibraries === undefined ? [] : yield* options.steamLibraries;

    const { exitCode } = yield* docker
      .exec(options.container, PACK_COMMAND, { timeout: PACK_TIMEOUT })
      .pipe(Effect.mapError(failed("pack")));
    if (exitCode !== 0)
      return yield* new ProfileError({
        stage: "pack",
        message: `cg-profile-pack exited with ${exitCode}`,
      });
    yield* checkPackedSize(options.container);
    const tar = yield* docker
      .getArchive(options.container, PACK_OUTPUT, { timeout: PACK_TIMEOUT })
      .pipe(Effect.flatMap(unpack), Effect.mapError(failed("export")));

    const { objectKey, sizeBytes } = yield* store
      .put(options.userId, tar)
      .pipe(Effect.mapError(failed("upload")));
    const accepted = yield* committer
      .commit({
        userId: options.userId,
        baseVersion: options.baseVersion,
        objectKey,
        sizeBytes,
        steamLoginSeeded: options.steamLoginSeeded,
        ...(options.steamLoginPutAt !== undefined
          ? { steamLoginPutAt: options.steamLoginPutAt }
          : {}),
        ...(options.steamLoginResetAt !== undefined
          ? { steamLoginResetAt: options.steamLoginResetAt }
          : {}),
        ...(steamLibraries.length > 0 ? { steamLibraries } : {}),
      })
      .pipe(Effect.mapError(failed("commit")));
    if (!accepted) {
      yield* Effect.logWarning("Profile commit rejected: stale base version", {
        ...log,
        baseVersion: options.baseVersion,
      });
      yield* store.remove(objectKey).pipe(
        Effect.catchTag("ProfileStoreError", (error) =>
          Effect.logWarning("Removing rejected profile object failed", {
            ...log,
            objectKey,
            error: error.message,
          }),
        ),
      );
      return yield* new ProfileError({
        stage: "commit",
        message: "rejected: stale base version",
      });
    }
  });
