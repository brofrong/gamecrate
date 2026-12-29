// Visual C++ и DirectX для Windows-игр. Steam ставит их сценарием перед запуском, если в реестре
// префикса нет отметки `HasRunKey`, а префикс сессии каждый раз новый — это лишние 15–30 с на
// каждый старт.
// Здесь те же установщики и отметки попадают в шаблон префикса.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STEAMAPPS_DIR } from "./Overlay";
import { getPath, isInstallDir, parseAppManifest, parseVdf } from "./steam/vdf";

/** Steamworks Common Redistributables. */
const REDIST_APP = "228980";
/** Прочее (.NET, PhysX) Proton подменяет своим, или оно нужно редко. */
const VC_KIND = "vcredist";
const DIRECTX_KIND = "DirectX";
/** Часть redist с DirectX June 2010: есть в `SharedDepots` только у игр, которым он нужен. */
const DIRECTX_DEPOT = "228990";
const INSTALL_DIR_VAR = "%INSTALLDIR%\\";

export interface Redist {
  /** Пакетный файл Windows: установщики и отметки в реестре. */
  readonly script: string;
  /** Имена отметок: сборка redist сменилась — шаблон устарел. */
  readonly names: ReadonlyArray<string>;
}

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const list = (dir: string) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

const text = (value: ReturnType<typeof getPath>) =>
  typeof value === "string" ? value : undefined;

/** Кавычка или перевод строки сломали бы разбор пакетного файла. */
const safe = (value: string) => !/["\r\n]/.test(value);

/** `stack` — каталоги `steamapps` в порядке слоёв, верхний первым. */
const redistDir = (stack: ReadonlyArray<string>) => {
  for (const steamapps of stack) {
    const fields = parseAppManifest(
      read(join(steamapps, `appmanifest_${REDIST_APP}.acf`)) ?? "",
    );
    if (fields?.StateFlags === "4" && isInstallDir(fields.installdir))
      return { steamapps, name: fields.installdir };
  }
  return undefined;
};

/** Игра без общих redist (`SharedDepots`) или их нет на диске — `undefined`. */
export const redistOf = (
  gameManifest: string,
  stack: ReadonlyArray<string>,
): Redist | undefined => {
  const shared = getPath(parseVdf(gameManifest), ["AppState", "SharedDepots"]);
  if (
    typeof shared !== "object" ||
    !shared.some((depot) => depot.value === REDIST_APP)
  )
    return undefined;
  const dir = redistDir(stack);
  if (dir === undefined) return undefined;
  const root = join(dir.steamapps, "common", dir.name, "_CommonRedist");
  const kinds = shared.some((depot) => depot.key === DIRECTX_DEPOT)
    ? [VC_KIND, DIRECTX_KIND]
    : [VC_KIND];
  const base = `Z:${`${STEAMAPPS_DIR}/common/${dir.name}/`.replaceAll("/", "\\")}`;
  const names: Array<string> = [];
  const lines: Array<string> = [];
  const versions = kinds.flatMap((kind) =>
    list(join(root, kind)).map((version) => join(root, kind, version)),
  );
  for (const version of versions) {
    const steps = getPath(
      parseVdf(read(join(version, "installscript.vdf")) ?? ""),
      ["InstallScript", "Run Process"],
    );
    if (typeof steps !== "object") continue;
    for (const step of steps) {
      if (typeof step.value === "string") continue;
      const key = text(getPath(step.value, ["HasRunKey"]));
      const process = text(getPath(step.value, ["process 1"]));
      const command = text(getPath(step.value, ["command 1"])) ?? "";
      if (
        key === undefined ||
        process?.startsWith(INSTALL_DIR_VAR) !== true ||
        ![key, process, command, step.key].every(safe)
      )
        continue;
      const path = `"${base}${process.slice(INSTALL_DIR_VAR.length)}"`;
      const run = path.toLowerCase().endsWith('.cmd"')
        ? "call"
        : 'start /wait ""';
      names.push(step.key);
      lines.push(
        `${run} ${path} ${command}`.trimEnd(),
        `call :done %ERRORLEVEL% "${key}" "${step.key}"`,
      );
    }
  }
  if (names.length === 0) return undefined;
  return {
    names,
    script: [
      "@echo off",
      ...lines,
      "exit /b 0",
      ":done",
      // 1638 — уже стоит версия новее, 3010 — нужна перезагрузка.
      "if %1==0 goto mark",
      "if %1==1638 goto mark",
      "if %1==3010 goto mark",
      "echo redist %3 failed: %1",
      "goto :eof",
      ":mark",
      // Steam — 32-битный: он ищет отметку в Wow6432Node.
      "reg add %2 /v %3 /t REG_DWORD /d 1 /f /reg:32",
      "goto :eof",
      "",
    ].join("\r\n"),
  };
};
