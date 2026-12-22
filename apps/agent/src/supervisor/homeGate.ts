// Ворота дома: контейнер стартует, пока профиль игрока ещё качается, а Steam и игру
// `cg-launch` образа запускает, только когда агент положил профиль и создал файл ворот.
import { existsSync, writeFileSync } from "node:fs";
import { Effect } from "effect";
import type { AgentConfigValues } from "../config";
import {
  type ContainerInfo,
  DockerError,
  type DockerClientShape,
} from "../DockerClient";
import {
  AGENT_HOME_GATE_LABEL,
  HOME_GATE_DIR,
  HOME_GATE_FILE,
  HOME_GATE_LABEL,
} from "./constants";
import { homeReadyMarker } from "./specs";

/**
 * Обе метки: новый образ у старого агента ворот не получает, и метки `home-ready` от него
 * ждать нельзя.
 */
export const isHomeGated = (container: Pick<ContainerInfo, "labels">) =>
  container.labels[HOME_GATE_LABEL] === "1" &&
  container.labels[AGENT_HOME_GATE_LABEL] === "1";

/** Агент упал раньше, чем положил профиль: в доме контейнера нечего сохранять. */
export const isHomeUnfinished = (
  config: AgentConfigValues,
  sessionId: string,
  container: Pick<ContainerInfo, "labels" | "running">,
) =>
  container.running &&
  isHomeGated(container) &&
  !existsSync(homeReadyMarker(config, sessionId));

/** До открытия ворот: иначе после падения агента начатая игра считалась бы пустым домом. */
export const markHomeReady = (config: AgentConfigValues, sessionId: string) =>
  Effect.try(() => writeFileSync(homeReadyMarker(config, sessionId), ""));

/** Повтор безвреден. Образ без ворот (каталога нет) — тоже успех. */
export const openHomeGate = (docker: DockerClientShape, container: string) =>
  docker
    .exec(container, [
      "sh",
      "-c",
      `[ ! -d ${HOME_GATE_DIR} ] || : > ${HOME_GATE_FILE}`,
    ])
    .pipe(
      Effect.flatMap(({ exitCode }) =>
        exitCode === 0
          ? Effect.void
          : Effect.fail(
              new DockerError({
                operation: "exec",
                message: `opening the home gate exited with ${exitCode}`,
              }),
            ),
      ),
    );
