// Раскладка слотов инструментов Steam; наполняет их `SteamTools`.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Option } from "effect";
import type { AgentConfigValues } from "./config";

export type ToolsSlot = "a" | "b";

/** С точкой: уборка слоёв сессий в `SCRATCH_DIR` такого имени не видит. */
export const TOOLS_DIR = ".tools";
/** Имя активного слота; меняется `rename`. */
export const TOOLS_ACTIVE_FILE = "active";
/** На томах, под которыми лежит слот: по ней он считается занятым. */
export const TOOLS_LABEL = "cg.tools";

export interface ToolsLayers {
  readonly slot: ToolsSlot;
  readonly steamapps: string;
  /** Whiteout на каждый инструмент слота. */
  readonly mask: string;
}

export const localSteamapps = (config: AgentConfigValues) =>
  join(config.libraryDir, "steamapps");

export const toolsRoot = (config: AgentConfigValues) =>
  join(config.scratchDir, TOOLS_DIR);

export const slotLayers = (
  config: AgentConfigValues,
  slot: ToolsSlot,
): ToolsLayers => ({
  slot,
  steamapps: join(toolsRoot(config), slot, "Steam", "steamapps"),
  mask: join(toolsRoot(config), slot, "mask"),
});

const isDirectory = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Нет готового слота — `undefined`: инструменты берутся из библиотеки. */
export const activeTools = (
  config: AgentConfigValues,
): ToolsLayers | undefined => {
  let slot: string;
  try {
    slot = readFileSync(
      join(toolsRoot(config), TOOLS_ACTIVE_FILE),
      "utf8",
    ).trim();
  } catch {
    return undefined;
  }
  if (slot !== "a" && slot !== "b") return undefined;
  const layers = slotLayers(config, slot);
  return isDirectory(layers.steamapps) && isDirectory(layers.mask)
    ? layers
    : undefined;
};

/**
 * Рантайм Proton и redist, которые Steam обновил при установке игры: в библиотеке под сессиями
 * их не заменить, а steamcmd их не скачает. На ФС установщика, ради `rename`; имя с точкой не
 * проходит `isValidId`, и уборка установок каталог не трогает.
 */
export const keptToolsDir = (config: AgentConfigValues): string | undefined =>
  Option.getOrUndefined(
    Option.map(config.installScratchDir, (dir) => join(dir, ".kept-tools")),
  );

/** Стопка для `lowerdir=`, верхний слой первым. */
export const toolsLower = (
  tools: ToolsLayers | undefined,
): ReadonlyArray<string> =>
  tools === undefined ? [] : [tools.steamapps, tools.mask];

export const toolsLabels = (
  tools: ToolsLayers | undefined,
): Readonly<Record<string, string>> =>
  tools === undefined ? {} : { [TOOLS_LABEL]: tools.slot };
