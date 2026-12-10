// Только разбор строк; файлы читает и опрашивает WorkerMonitor.
import type { WorkerHardware, WorkerStats } from "@cg/rpc";

export const NVIDIA_SMI_ARGS = [
  "--query-gpu=name,memory.total,memory.used,utilization.gpu,utilization.encoder,temperature.gpu,driver_version",
  "--format=csv,noheader,nounits",
];

/**
 * Не `--query-compute-apps`: тот видит только `C`/`C+G`, а здесь видны и
 * графические `G` (Xwayland, labwc, часть игр).
 */
export const NVIDIA_SMI_PROCESSES_ARGS = ["-q", "-x", "-d", "PIDS"];

/** `idle` — idle + iowait. */
export type CpuTimes = { readonly idle: number; readonly total: number };

/**
 * Агрегатная строка `cpu ` (у `cpu0` нет пробела после имени). Порядок полей:
 * user nice system idle iowait …; простой — idle + iowait, как у `free`/`top`.
 */
export const parseCpuTimes = (procStat: string): CpuTimes => {
  const line = procStat.split("\n").find((l) => l.startsWith("cpu "));
  if (line === undefined) return { idle: 0, total: 0 };
  const fields = line
    .trim()
    .split(/\s+/)
    .slice(1)
    .map((value) => Number(value) || 0);
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0);
  const total = fields.reduce((sum, value) => sum + value, 0);
  return { idle, total };
};

/** `Δtotal = 0` (тот же снимок или сбой чтения) — 0, а не `NaN`. */
export const cpuPercent = (prev: CpuTimes, next: CpuTimes): number => {
  const deltaTotal = next.total - prev.total;
  if (deltaTotal <= 0) return 0;
  const deltaIdle = next.idle - prev.idle;
  return Math.round(100 * (1 - deltaIdle / deltaTotal));
};

/** В кБ. */
const meminfoField = (lines: ReadonlyArray<string>, key: string): number => {
  const line = lines.find((l) => l.startsWith(`${key}:`));
  if (line === undefined) return 0;
  const match = /(\d+)/.exec(line.slice(key.length + 1));
  return match === null ? 0 : Number(match[1]);
};

/**
 * Как считает `free`. Поля `/proc/meminfo` бывают несогласованы (`SReclaimable`
 * временно больше кэша), и `used` уходит в минус; тогда кэш не вычитается, а в
 * крайнем случае 0 — схема RPC не пропускает отрицательные байты.
 */
export const parseMeminfo = (text: string): WorkerStats["memory"] => {
  const lines = text.split("\n");
  const totalKb = meminfoField(lines, "MemTotal");
  const freeKb = meminfoField(lines, "MemFree");
  const cacheKb =
    meminfoField(lines, "Buffers") +
    meminfoField(lines, "Cached") +
    meminfoField(lines, "SReclaimable");
  const usedKb = totalKb - freeKb - cacheKb;
  const safeUsedKb = usedKb >= 0 ? usedKb : Math.max(totalKb - freeKb, 0);
  return {
    totalBytes: totalKb * 1024,
    usedBytes: safeUsedKb * 1024,
    cacheBytes: cacheKb * 1024,
  };
};

/** Поля `cpu cores` нет на виртуалках и некоторых ARM — тогда `cores = threads`. */
export const parseCpuInfo = (
  text: string,
): { model: string; cores: number; threads: number } => {
  let model = "";
  let cores: number | undefined;
  let threads = 0;
  let modelSeen = false;
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key === "processor") threads++;
    else if (key === "model name" && !modelSeen) {
      model = value;
      modelSeen = true;
    } else if (key === "cpu cores" && cores === undefined)
      cores = Number(value);
  }
  return { model, cores: cores ?? threads, threads };
};

/** `nvidia-smi` отдаёт память в МиБ. */
const MiB = 2 ** 20;

const smiField = (raw: string | undefined): string | null => {
  const value = raw?.trim() ?? "";
  return value === "" || value === "[N/A]" ? null : value;
};

/**
 * Заглушки драйвера (`[Not Supported]`, `[Unknown Error]` и т.п.) — `null`, а не
 * `NaN`: `NaN` не проходит схему RPC, и такой снимок уронил бы соединение агента.
 */
const smiNumber = (raw: string | undefined): number | null => {
  const value = smiField(raw);
  if (value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** `null` в поле — GPU без энкодера, неподдерживаемый счётчик и т.п. */
export const parseNvidiaSmi = (
  csv: string,
): Array<{
  name: string;
  memoryTotalBytes: number | null;
  memoryUsedBytes: number | null;
  utilPercent: number | null;
  encoderPercent: number | null;
  temperatureC: number | null;
  driver: string | null;
}> =>
  csv
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => {
      const [name, memTotal, memUsed, util, encoder, temp, driver] =
        line.split(",");
      const memTotalMib = smiNumber(memTotal);
      const memUsedMib = smiNumber(memUsed);
      return {
        name: name?.trim() ?? "",
        memoryTotalBytes: memTotalMib === null ? null : memTotalMib * MiB,
        memoryUsedBytes: memUsedMib === null ? null : memUsedMib * MiB,
        utilPercent: smiNumber(util),
        encoderPercent: smiNumber(encoder),
        temperatureC: smiNumber(temp),
        driver: smiField(driver),
      };
    });

/** Без вложенных тегов. */
const xmlField = (xml: string, tag: string): string | undefined =>
  new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1]?.trim();

/** `pid` — в пространстве хоста: так NVML отдаёт и в контейнере агента. */
export const parseGpuProcesses = (
  xml: string,
): ReadonlyArray<{ pid: number; usedBytes: number | null }> => {
  const result: Array<{ pid: number; usedBytes: number | null }> = [];
  for (const [, body = ""] of xml.matchAll(
    /<process_info>([\s\S]*?)<\/process_info>/g,
  )) {
    const pid = Number(xmlField(body, "pid"));
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const used = /^(\d+(?:\.\d+)?)\s*MiB$/.exec(
      xmlField(body, "used_memory") ?? "",
    );
    result.push({
      pid,
      usedBytes: used === null ? null : Number(used[1]) * MiB,
    });
  }
  return result;
};

export type BlockDeviceInfo = {
  readonly rotational: 0 | 1;
  readonly sizeSectors: number;
  readonly mdLevel: string | null;
  readonly slaves: ReadonlyArray<string>;
};

const virtualDevice = /^(loop|ram|zram|dm-|sr)/;

/**
 * `undefined` — не физический диск или не подключён. `/sys/block` считает
 * размер в 512-байтных секторах даже при другом физическом блоке.
 */
export const classifyBlockDevice = (
  name: string,
  info: BlockDeviceInfo,
): WorkerHardware["disks"][number] | undefined => {
  if (info.sizeSectors === 0) return undefined;
  if (virtualDevice.test(name)) return undefined;
  const sizeBytes = info.sizeSectors * 512;
  if (name.startsWith("nvme"))
    return { name, kind: "nvme", sizeBytes, raidLevel: null, members: [] };
  if (name.startsWith("md"))
    return {
      name,
      kind: "raid",
      sizeBytes,
      raidLevel: info.mdLevel,
      members: [...info.slaves],
    };
  return {
    name,
    kind: info.rotational === 1 ? "hdd" : "ssd",
    sizeBytes,
    raidLevel: null,
    members: [],
  };
};
