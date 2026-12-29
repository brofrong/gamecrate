import { statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { allowedDisplaySize, type OwnGamePackage } from "@cg/rpc";
import { Effect, Option } from "effect";
import type { AgentConfigValues } from "../config";
import type { ContainerSpec } from "../DockerClient";
import { EGS_LEGENDARY_TMPFS } from "../egs/EgsGames";
import {
  OWN_GAME_LABEL,
  OWN_GAME_MOUNT,
  OWN_GAME_RUN,
  ownGameDir,
  sharedOwnGameDir,
} from "../ownGames/scan";
import { mountsFor, sessionLayers } from "../Overlay";
import { ShareCommand } from "../SharedLibrary";
import { gameEnv } from "../steam/gameQuirks";
import { EGS_GAME_RUN } from "./commands";
import {
  AGENT_HOME_GATE_LABEL,
  BASE_VERSION_LABEL,
  EGS_GAME_LABEL,
  HOME_GATE_FILE,
  HOME_READY_MARKER,
  PROFILE_SAVED_MARKER,
  SELKIES_PORT,
  SHM_SIZE_BYTES,
  USER_LABEL,
} from "./constants";
import { formatBaseVersion, formatOwnGame } from "./labels";
import type { StartSession } from "./session";

export const containerName = (sessionId: string) => `cg-session-${sessionId}`;
export const profileSavedMarker = (
  config: AgentConfigValues,
  sessionId: string,
) => join(config.scratchDir, sessionId, PROFILE_SAVED_MARKER);
export const homeReadyMarker = (config: AgentConfigValues, sessionId: string) =>
  join(config.scratchDir, sessionId, HOME_READY_MARKER);
export const streamUrlFor = (sessionId: string) =>
  `http://${containerName(sessionId)}:${SELKIES_PORT}`;

/** Куда Debian-хосту пробрасывать `libnvidia-allocator` (GBM-бэкенд NVIDIA). */
export const GBM_TARGETS = [
  "/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.1",
  "/usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so",
];

/**
 * Пароль Selkies базового образа по умолчанию общеизвестный (`mypasswd`), поэтому случайный
 * на каждый контейнер; нигде не логируется и не сообщается.
 */
export const sessionPassword = () => randomBytes(24).toString("base64url");

/**
 * `PASSWD` пустой: с ним entrypoint зовёт `sudo-root chpasswd`, который при
 * `no-new-privileges` не срабатывает, но держит старт стола 2 с.
 */
export const passwordEnv = (password: string) => ({
  PASSWD: "",
  SELKIES_BASIC_AUTH_PASSWORD: password,
});

/** Общее для сессии и установщика; `binds` идут после GBM. */
export const desktopSpec = (
  config: AgentConfigValues,
  {
    binds = [],
    tmpfs = {},
    ...fields
  }: Pick<ContainerSpec, "name" | "env" | "labels" | "udpPorts" | "mounts"> & {
    readonly binds?: ReadonlyArray<string>;
    /** Доп. tmpfs поверх `/dev/input` (EGS-игра — каталог состояния Legendary). */
    readonly tmpfs?: ContainerSpec["tmpfs"];
  },
): ContainerSpec => ({
  ...fields,
  image: config.sessionImage,
  network: config.sessionNetwork,
  binds: [
    ...Option.match(config.gbmAllocatorPath, {
      onNone: () => [],
      onSome: (path) => GBM_TARGETS.map((target) => `${path}:${target}:ro`),
    }),
    ...binds,
  ],
  runtime: "nvidia",
  gpus: true,
  shmSizeBytes: SHM_SIZE_BYTES,
  // В базовом образе у `ubuntu` `NOPASSWD: ALL` в sudoers, а /etc/shadow ему
  // принадлежит (su root): без этого флага любой процесс контейнера получает root.
  securityOpt: ["no-new-privileges:true"],
  // Интерпозеру геймпадов Selkies нужен каталог /dev/input (файлов в нём нет);
  // entrypoint создаёт его через sudo-root, что при no-new-privileges невозможно.
  tmpfs: { "/dev/input": "mode=1777,size=64k,nosuid,nodev,noexec", ...tmpfs },
});

/**
 * Поток идёт с 60 кадрами в секунду. Без предела часть игр рисует тысячи и зря греет видеокарту;
 * запас вдвое — чтобы кадр в потоке был свежим.
 */
const FRAME_LIMIT = "120";

export const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Сначала локальный диск, потом общая библиотека. Её проверяет `ShareCommand`
 * с таймаутом: NFS `hard` без сервера повесил бы синхронный `statSync`.
 */
export const resolveOwnGameDir = (
  config: AgentConfigValues,
  pkg: OwnGamePackage,
): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function* () {
    if (Option.isSome(config.gamesDir)) {
      const local = ownGameDir(config.gamesDir.value, pkg);
      if (isDirectory(local)) return Option.some(local);
    }
    if (Option.isNone(config.sharedLibraryDir)) return Option.none();
    const shared = sharedOwnGameDir(config.sharedLibraryDir.value, pkg);
    const share = yield* ShareCommand;
    const found = yield* share
      .exists(shared)
      .pipe(Effect.orElseSucceed(() => false));
    return found ? Option.some(shared) : Option.none();
  });

/**
 * Размер экрана читается entrypoint'ом только при старте: у идущей сессии он не
 * меняется. `maxBitrateMbps` — из тарифа пользователя; нет (старый оркестратор) —
 * 40 Мбит/с; Selkies ждёт кбит/с и стартует не выше 10 Мбит/с, даже если потолок
 * выше. EGS-игре доп. `binds` не нужны: игра и её префикс видны через те же
 * overlay-слои `steamapps`.
 */
export const sessionSpec = (
  config: AgentConfigValues,
  command: StartSession,
  password: string,
  {
    masterToken,
    ownGameDir: ownDir,
    gpuFacts,
  }: {
    readonly masterToken?: string | undefined;
    /** Из `resolveOwnGameDir`; нужен, если в команде есть `ownGame`. */
    readonly ownGameDir?: string | undefined;
    /** Ответ пробы GPU из прошлой сессии этого агента (`gpuFacts.ts`). */
    readonly gpuFacts?: string | undefined;
  } = {},
): ContainerSpec => {
  const { width, height } = allowedDisplaySize(command.display);
  const bitrateCapMbps = command.maxBitrateMbps ?? 40;
  const own = command.ownGame;
  const egs = command.egs;
  return desktopSpec(config, {
    name: containerName(command.sessionId),
    env: {
      CG_APP_ID: String(command.appId),
      DXVK_FRAME_RATE: FRAME_LIMIT,
      VKD3D_FRAME_RATE: FRAME_LIMIT,
      ...gameEnv(command.appId),
      SELKIES_WEBRTC_UDP_MUX_PORT: String(command.udpPort),
      SELKIES_WEBRTC_PUBLIC_IP: config.publicIp,
      ...passwordEnv(password),
      CG_HOME_GATE: HOME_GATE_FILE,
      ...(gpuFacts !== undefined ? { CG_GPU_FACTS: gpuFacts } : {}),
      SELKIES_MANUAL_WIDTH: String(width),
      SELKIES_MANUAL_HEIGHT: String(height),
      DISPLAY_SIZEW: String(width),
      DISPLAY_SIZEH: String(height),
      SELKIES_VIDEO_BITRATE: `${Math.min(10_000, bitrateCapMbps * 1000)},2000-${bitrateCapMbps * 1000}`,
      ...(own !== undefined ? { CG_GAME: OWN_GAME_RUN } : {}),
      ...(egs !== undefined
        ? {
            CG_GAME: EGS_GAME_RUN,
            CG_EGS_APP: egs.appName,
            CG_EGS_ACCOUNT_ID: egs.accountId,
          }
        : {}),
      ...(masterToken !== undefined
        ? { SELKIES_MASTER_TOKEN: masterToken }
        : {}),
    },
    labels: {
      "cg.session": command.sessionId,
      "cg.slot": String(command.slot),
      "cg.app": String(command.appId),
      [USER_LABEL]: command.userId,
      [AGENT_HOME_GATE_LABEL]: "1",
      [BASE_VERSION_LABEL]: formatBaseVersion(command.profile?.version ?? null),
      ...(own !== undefined ? { [OWN_GAME_LABEL]: formatOwnGame(own) } : {}),
      ...(egs !== undefined ? { [EGS_GAME_LABEL]: egs.appName } : {}),
    },
    udpPorts: [command.udpPort],
    mounts: mountsFor(sessionLayers(config, command.sessionId)),
    ...(own !== undefined && ownDir !== undefined
      ? { binds: [`${ownDir}:${OWN_GAME_MOUNT}:ro`] }
      : {}),
    ...(egs !== undefined ? { tmpfs: EGS_LEGENDARY_TMPFS } : {}),
  });
};
