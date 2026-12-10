// Команды `docker exec` внутри контейнера сессии.
import { OWN_GAME_MOUNT, OWN_GAME_RUN } from "../OwnGames";
import {
  CLOUD_LOG,
  CLOUD_MARKER,
  GAME_EXIT_FILE,
  SELKIES_PORT,
} from "./constants";
import type { Target } from "./session";

/**
 * Шаблон процесса игры для `pgrep -f`/`pkill -f` (procps: расширенные регулярные
 * выражения по командной строке через пробел). Якорь `( |$)`: `AppId=10` не
 * совпадает с `AppId=105`.
 */
export const gamePattern = (appId: number) => `AppId=${appId}( |$)`;

/**
 * Шаблон процесса своей игры для `pgrep -f` — обёртка `cg-game-exit` с
 * `OWN_GAME_RUN`: она живёт, пока не запишет `GAME_EXIT_FILE` (сама игра после
 * `exec` в `run` — `/opt/cg-game/<бинарник>`, её конец ещё не записан).
 */
export const OWN_GAME_PATTERN = `cg-game-exit ${OWN_GAME_RUN}( |$)`;

/** `CG_GAME` EGS-игры (план «Epic Games Store»): запускает Legendary через `cg-game-exit`. */
export const EGS_GAME_RUN = "/usr/local/bin/cg-egs-launch";

/**
 * Шаблон процесса EGS-игры для `pgrep -f` — обёртка `cg-game-exit` с
 * `EGS_GAME_RUN` (как `OWN_GAME_PATTERN` у своей игры).
 */
export const EGS_GAME_PATTERN = `cg-game-exit ${EGS_GAME_RUN}( |$)`;

/** Команды внутри контейнера (`docker exec`, без shell). */
export const commands = {
  /**
   * Selkies отвечает: curl внутри контейнера (в образе он есть), на
   * `localhost` сессии — проверка не зависит от сети `cg-sessions` и правил
   * изоляции (стрим агент сам тоннелирует в `cg-session-<id>:8080`, TunnelClient).
   */
  probe: [
    "curl",
    "-fsS",
    "-o",
    "/dev/null",
    "--max-time",
    "5",
    `http://localhost:${SELKIES_PORT}/api/status`,
  ],
  /**
   * Та же проба для защищённой сессии: ключ читает сама команда из
   * `$SELKIES_MASTER_TOKEN` окружения контейнера (`sh -c`, а не литерал
   * аргумента `docker exec`) — наружу, в аргументы вызова, он не попадает.
   */
  probeWithKey: [
    "sh",
    "-c",
    `curl -fsS -o /dev/null --max-time 5 -H "Authorization: Bearer $SELKIES_MASTER_TOKEN" http://localhost:${SELKIES_PORT}/api/status`,
  ],
  /** Напрямую, не через `sh -c`: иначе pgrep найдёт сам shell. */
  game: (appId: number) => ["pgrep", "-f", gamePattern(appId)],
  closeGame: (appId: number) => ["pkill", "-TERM", "-f", gamePattern(appId)],
  cloud: ["grep", "-cF", CLOUD_MARKER, CLOUD_LOG],
  /** Чем кончился процесс игры (`cg-game-exit`, файла нет — код ≠ 0). */
  gameExit: ["cat", GAME_EXIT_FILE],
  /** Текущий этап запуска игры (`steam`…`visible`, контракт образа). */
  stage: (appId: number) => ["/usr/local/bin/cg-session-stage", String(appId)],
  /** Своя игра: жива обёртка `cg-game-exit` пакета. */
  ownGame: ["pgrep", "-f", OWN_GAME_PATTERN],
  /**
   * Своя игра: SIGTERM всему из пакета (`run`/бинарник игры). Обёртка
   * (`/usr/local/bin/cg-game-exit …`) под шаблон не попадает — и сигнал
   * переживает (trap), чтобы записать конец игры.
   */
  closeOwnGame: ["pkill", "-TERM", "-f", `^${OWN_GAME_MOUNT}/`],
  /** Своя игра: этап `computer`|`loading`|`visible` (контракт образа). */
  ownStage: ["/usr/local/bin/cg-session-stage", "--own"],
  /** EGS-игра: жива обёртка `cg-game-exit` лаунчера Legendary. */
  egsGame: ["pgrep", "-f", EGS_GAME_PATTERN],
  /** EGS-игра: отзывает сессию Epic и завершает игру (contract Task 3). */
  closeEgsGame: ["/usr/local/bin/cg-egs-close"],
  /** EGS-игра: этап `computer`|`prepare`|`loading`|`visible` (контракт образа). */
  egsStage: ["/usr/local/bin/cg-session-stage", "--egs"],
} as const;

/** Сессия своей игры (пакет в `/opt/cg-game`), а не Steam. */
export const isOwn = (target: Target) => target.ownGame !== undefined;

/** Сессия игры Epic Games Store (план «Epic Games Store»), а не Steam и не своя игра. */
export const isEgs = (target: Target) => target.egs !== undefined;

/** Команды игры сессии: Steam-игра по `appId`, своя игра из пакета или EGS-игра через Legendary. */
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
