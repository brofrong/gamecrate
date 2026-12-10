// Имена и спецификации контейнеров сессии.
import { statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { allowedDisplaySize, type OwnGamePackage } from "@cg/rpc";
import { Option } from "effect";
import type { AgentConfigValues } from "../config";
import type { ContainerSpec } from "../DockerClient";
import { EGS_LEGENDARY_TMPFS } from "../egs/EgsGames";
import {
  OWN_GAME_LABEL,
  OWN_GAME_MOUNT,
  OWN_GAME_RUN,
  ownGameDir,
} from "../OwnGames";
import { mountsFor, sessionLayers } from "../Overlay";
import { EGS_GAME_RUN } from "./commands";
import {
  BASE_VERSION_LABEL,
  EGS_GAME_LABEL,
  PROFILE_SAVED_MARKER,
  SELKIES_PORT,
  SHM_SIZE_BYTES,
  USER_LABEL,
} from "./constants";
import { formatBaseVersion, formatOwnGame } from "./labels";
import type { StartSession } from "./session";

export const containerName = (sessionId: string) => `cg-session-${sessionId}`;
/** `<SCRATCH_DIR>/<id>/profile-saved` (см. `PROFILE_SAVED_MARKER`). */
export const profileSavedMarker = (
  config: AgentConfigValues,
  sessionId: string,
) => join(config.scratchDir, sessionId, PROFILE_SAVED_MARKER);
export const streamUrlFor = (sessionId: string) =>
  `http://${containerName(sessionId)}:${SELKIES_PORT}`;

/** Куда Debian-хосту пробрасывать `libnvidia-allocator` (GBM-бэкенд NVIDIA). */
export const GBM_TARGETS = [
  "/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.1",
  "/usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so",
];

/**
 * Пароль пользователя `ubuntu` в контейнере (`PASSWD` базового образа, по умолчанию
 * общеизвестный `mypasswd`): случайный на каждый контейнер, нигде не логируется и
 * не сообщается. Entrypoint применяет его через `sudo-root chpasswd` — при
 * `no-new-privileges` это не удаётся (и не нужно: поднять права нечем).
 */
export const sessionPassword = () => randomBytes(24).toString("base64url");

/**
 * Графический контейнер со Steam (сессия, установщик; образ-киоск — композитор
 * labwc без рабочего стола): образ сессии, сеть сессий, GPU NVIDIA и GBM-бэкенд,
 * права и `/dev/input` — одинаково у всех. `binds` — дополнительные
 * bind-монтирования, после GBM (сессия своей игры — пакет игры).
 */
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
 * Каталог пакета своей игры на хосте (`<GAMES_DIR>/<slug>/<version>`); нет
 * `GAMES_DIR` — `None`. Есть ли каталог, проверяет `start`.
 */
export const ownGameSource = (config: AgentConfigValues, pkg: OwnGamePackage) =>
  Option.map(config.gamesDir, (gamesDir) => ownGameDir(gamesDir, pkg));

/** `path` — существующий каталог. */
export const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Контейнер сессии для `StartSession`: дом — слой контейнера, клиент Steam и
 * библиотека — overlay-тома сессии (`sessionLayers`), профиль кладётся до старта.
 * Размер экрана — `command.display` против белого списка (`allowedDisplaySize`,
 * проверяется и здесь, и в оркестраторе); нет поля или размер не из списка —
 * 1920×1080. Разрешение идущей сессии не меняется — эти переменные читаются
 * entrypoint'ом только при старте контейнера. Потолок битрейта
 * (`SELKIES_VIDEO_BITRATE`) — `command.maxBitrateMbps` из тарифа пользователя
 * (спека 2026-11-10 §2, Task 8), нет поля (старый оркестратор) — 40 Мбит/с:
 * Selkies ждёт кбит/с и стартует не выше 10 Мбит/с, даже если потолок выше.
 * Своя игра (`command.ownGame`): пакет только для чтения в `OWN_GAME_MOUNT`,
 * `CG_GAME` — запускать его вместо Steam, метка `OWN_GAME_LABEL`; слои Steam
 * те же.
 * EGS-игра (`command.egs`, план «Epic Games Store»): `CG_GAME` — запускать
 * `cg-egs-launch` вместо Steam, `CG_EGS_APP`/`CG_EGS_ACCOUNT_ID` — какую игру
 * и каким аккаунтом; tmpfs Legendary (`EGS_LEGENDARY_TMPFS`, как у
 * установщика), метка `EGS_GAME_LABEL`. Доп. `binds` не нужны — игра и её
 * префикс видны через те же overlay-слои `steamapps`, что у Steam-игры (код
 * обмена кладёт `launch`, не сюда).
 */
export const sessionSpec = (
  config: AgentConfigValues,
  command: StartSession,
  password: string,
  masterToken?: string,
): ContainerSpec => {
  const { width, height } = allowedDisplaySize(command.display);
  const bitrateCapMbps = command.maxBitrateMbps ?? 40;
  const own = command.ownGame;
  const egs = command.egs;
  return desktopSpec(config, {
    name: containerName(command.sessionId),
    env: {
      CG_APP_ID: String(command.appId),
      SELKIES_WEBRTC_UDP_MUX_PORT: String(command.udpPort),
      SELKIES_WEBRTC_PUBLIC_IP: config.publicIp,
      PASSWD: password,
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
      // Главный ключ защищённого режима Selkies (задача 4): оркестратор
      // прислал токен владельца в StartSession — агент сам завёл ключ и
      // положит его в контейнер; нет ключа — стрим без токенов, как раньше.
      ...(masterToken !== undefined
        ? { SELKIES_MASTER_TOKEN: masterToken }
        : {}),
    },
    labels: {
      "cg.session": command.sessionId,
      "cg.slot": String(command.slot),
      "cg.app": String(command.appId),
      [USER_LABEL]: command.userId,
      [BASE_VERSION_LABEL]: formatBaseVersion(command.profile?.version ?? null),
      ...(own !== undefined ? { [OWN_GAME_LABEL]: formatOwnGame(own) } : {}),
      ...(egs !== undefined ? { [EGS_GAME_LABEL]: egs.appName } : {}),
    },
    udpPorts: [command.udpPort],
    mounts: mountsFor(sessionLayers(config, command.sessionId)),
    ...(own !== undefined
      ? {
          binds: Option.match(ownGameSource(config, own), {
            onNone: () => [],
            onSome: (dir) => [`${dir}:${OWN_GAME_MOUNT}:ro`],
          }),
        }
      : {}),
    ...(egs !== undefined ? { tmpfs: EGS_LEGENDARY_TMPFS } : {}),
  });
};
