import { OWN_GAME_MOUNT, OWN_GAME_RUN } from "../ownGames/scan";
import {
  CLOUD_LOG,
  GAME_EXIT_FILE,
  GAME_FPS_SECONDS,
  SELKIES_PORT,
} from "./constants";
import type { Target } from "./session";

/**
 * Шаблон для `pgrep -f` (procps: расширенные регулярные выражения по командной строке через
 * пробел). Конец — пробел или конец строки: `AppId=10` не совпадает с `AppId=105`.
 *
 * Перед игрой Steam ставит её зависимости тем же `reaper … AppId=<id> Install=1 -- …`. Принять
 * его за игру нельзя: его конец выглядел бы выходом из игры и закрыл бы сессию до её старта.
 */
const runningGamePattern = (appId: number) => `AppId=${appId}( [^I]|$)`;

/**
 * Ищем обёртку, а не саму игру: обёртка живёт, пока не запишет `GAME_EXIT_FILE`, а
 * у вышедшей игры конец может быть ещё не записан.
 */
export const OWN_GAME_PATTERN = `cg-game-exit ${OWN_GAME_RUN}( |$)`;

/** `CG_GAME` EGS-игры: запускает Legendary через `cg-game-exit`. */
export const EGS_GAME_RUN = "/usr/local/bin/cg-egs-launch";

export const EGS_GAME_PATTERN = `cg-game-exit ${EGS_GAME_RUN}( |$)`;

/** Команды внутри контейнера (`docker exec`, без shell). */
export const commands = {
  /** На `localhost` сессии: проверка не зависит от сети `cg-sessions` и правил изоляции. */
  probe: [
    "curl",
    "-fsS",
    "-o",
    "/dev/null",
    "--max-time",
    "5",
    `http://localhost:${SELKIES_PORT}/api/status`,
  ],
  /** Ключ берёт `sh -c` из окружения контейнера: в аргументы `docker exec` он не попадает. */
  probeWithKey: [
    "sh",
    "-c",
    `curl -fsS -o /dev/null --max-time 5 -H "Authorization: Bearer $SELKIES_MASTER_TOKEN" http://localhost:${SELKIES_PORT}/api/status`,
  ],
  /** Напрямую, не через `sh -c`: иначе pgrep найдёт сам shell. */
  game: (appId: number) => ["pgrep", "-f", runningGamePattern(appId)],
  closeGame: (appId: number) => ["/usr/local/bin/cg-game-close", String(appId)],
  /** Только своя игра: Steam так же синхронизирует раскладки геймпада (AppID 241100). */
  cloud: (appId: number) => [
    "grep",
    "-E",
    `\\[AppID ${appId}\\] (Starting sync \\(up,AC Exit|Upload complete)`,
    CLOUD_LOG,
  ],
  /** Файла нет — код ≠ 0. */
  gameExit: ["cat", GAME_EXIT_FILE],
  stage: (appId: number) => ["/usr/local/bin/cg-session-stage", String(appId)],
  ownGame: ["pgrep", "-f", OWN_GAME_PATTERN],
  /** Обёртка `cg-game-exit` под шаблон не попадает и переживает сигнал, чтобы записать конец игры. */
  closeOwnGame: ["pkill", "-TERM", "-f", `^${OWN_GAME_MOUNT}/`],
  ownStage: ["/usr/local/bin/cg-session-stage", "--own"],
  egsGame: ["pgrep", "-f", EGS_GAME_PATTERN],
  /** Отзывает сессию Epic и завершает игру (`wineserver -k`). */
  closeEgsGame: ["/usr/local/bin/cg-egs-close"],
  egsStage: ["/usr/local/bin/cg-session-stage", "--egs"],
  gameFps: [
    "/usr/local/bin/cg-session-exec",
    "/usr/local/bin/cg-game-fps",
    String(GAME_FPS_SECONDS),
  ],
  windows: ["/usr/local/bin/cg-session-windows", "list"],
  focusWindow: (id: string) => [
    "/usr/local/bin/cg-session-windows",
    "focus",
    id,
  ],
} as const;

export const isOwn = (target: Target) => target.ownGame !== undefined;

export const isEgs = (target: Target) => target.egs !== undefined;

export const gameCommands = (target: Target) =>
  isOwn(target)
    ? {
        game: commands.ownGame,
        closeGame: commands.closeOwnGame,
        stage: commands.ownStage,
      }
    : isEgs(target)
      ? {
          game: commands.egsGame,
          closeGame: commands.closeEgsGame,
          stage: commands.egsStage,
        }
      : {
          game: commands.game(target.appId),
          closeGame: commands.closeGame(target.appId),
          stage: commands.stage(target.appId),
        };
