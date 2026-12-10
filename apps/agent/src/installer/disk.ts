// Работа установщика с диском хоста: размер каталога загрузки и перенос
// установленных приложений из upper-слоя в библиотеку.
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { lstat as lstatAsync, readdir as readdirAsync } from "node:fs/promises";
import { join } from "node:path";
import { Context, Effect } from "effect";
import { MANIFEST_FILE } from "../GameRemoval";
import { isInstallDir, parseAppManifest } from "../steam/vdf";

/**
 * Сколько места занимают обычные файлы под `dir` рекурсивно — выделенные
 * блоки (`blocks * 512`), а не `size`: Steam может заранее растянуть или
 * создать разреженными файлы на весь размер, и процент прыгнул бы к 100 %.
 * Агент читает upper хоста напрямую, overlay тут ни при чём; асинхронно — та
 * же ФС, что у библиотеки, и тот же процесс может держать живые сессии (роли
 * worker+gamestore), опрос не должен блокировать его event loop. Ссылки не
 * разыменовываются (`lstat`). Каталога нет или запись не читается (гонка с
 * Steam, права) — пропускается, сбоя наружу нет.
 */
export const downloadingBytes = (dir: string): Effect.Effect<number> =>
  Effect.promise(async () => {
    const walk = async (path: string): Promise<number> => {
      let entries;
      try {
        entries = await readdirAsync(path, { withFileTypes: true });
      } catch {
        return 0;
      }
      let total = 0;
      for (const entry of entries) {
        const full = join(path, entry.name);
        if (entry.isDirectory()) total += await walk(full);
        else if (entry.isFile()) {
          try {
            total += (await lstatAsync(full)).blocks * 512;
          } catch {
            // гонка со Steam/права — пропускаем, не валим установку
          }
        }
      }
      return total;
    };
    return walk(dir);
  });

export type DownloadingBytesShape = (dir: string) => Effect.Effect<number>;

/**
 * Как измерять каталог загрузки — по умолчанию настоящий асинхронный обход
 * (`downloadingBytes`). Как и `FreeSpace` в `DiskSpace.ts`: тесты подменяют
 * синхронным фейком — настоящий промис внутри цикла опроса, driven
 * `TestClock`, рвёт цепочку, которой `TestClock.adjust` сам продвигает подряд
 * идущие `Effect.sleep`, и гоняется с реальным event loop не детерминированно.
 */
export const DownloadingBytes = Context.Reference<DownloadingBytesShape>(
  "@cg/agent/DownloadingBytes",
  { defaultValue: () => downloadingBytes },
);

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Ошибка `Effect.try` из-за отсутствующего каталога (`ENOENT`). */
export const isMissing = (error: unknown) => {
  const cause = (error as { cause?: unknown } | undefined)?.cause ?? error;
  return (cause as { code?: unknown } | undefined)?.code === "ENOENT";
};

export interface Promotion {
  readonly appId: number;
  readonly dir: { readonly from: string; readonly to: string };
  readonly manifest: { readonly from: string; readonly to: string };
}

export interface PromotionPlan {
  /** Новые приложения: каталог и манифест из upper в библиотеку. */
  readonly moves: ReadonlyArray<Promotion>;
  /** Приложения, чей манифест уже в библиотеке: не трогаются. */
  readonly existing: ReadonlyArray<number>;
}

/**
 * Что перенести из upper apps-слоя (`upper`, overlay уже размонтирован) в
 * библиотеку (`lower`): каждый обычный файл `appmanifest_<id>.acf` со
 * `StateFlags 4` и тем же `appid`, которого нет в библиотеке, вместе с обычным
 * каталогом `common/<installdir>`, которого в библиотеке тоже нет. Всё прочее
 * (`compatdata`, `workshop`, `shadercache`, `Steam Controller Configs`,
 * обновления игр библиотеки, ссылки, whiteout-устройства) не переносится.
 */
export const planPromotion = (upper: string, lower: string): PromotionPlan => {
  const moves: Array<Promotion> = [];
  const existing: Array<number> = [];
  const dirs = new Set<string>();
  const entries = readdirSync(upper, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const match = MANIFEST_FILE.exec(entry.name);
    if (match === null) continue;
    const appId = Number(match[1]);
    if (lstat(join(lower, entry.name)) !== undefined) {
      existing.push(appId);
      continue;
    }
    if (!entry.isFile()) continue;
    const fields = parseAppManifest(
      readFileSync(join(upper, entry.name), "utf8"),
    );
    if (
      fields === undefined ||
      fields.appid !== match[1] ||
      fields.StateFlags !== "4"
    )
      continue;
    const installDir = fields.installdir;
    if (!isInstallDir(installDir) || dirs.has(installDir)) continue;
    const from = join(upper, "common", installDir);
    const to = join(lower, "common", installDir);
    if (lstat(from)?.isDirectory() !== true || lstat(to) !== undefined)
      continue;
    dirs.add(installDir);
    moves.push({
      appId,
      dir: { from, to },
      manifest: {
        from: join(upper, entry.name),
        to: join(lower, entry.name),
      },
    });
  }
  return { moves, existing };
};

/**
 * Перенос `rename` (upper и библиотека на одной ФС): каталог раньше манифеста —
 * Steam не увидит в библиотеке «установленную» игру без файлов.
 */
export const applyPromotion = (plan: PromotionPlan, lower: string) => {
  if (plan.moves.length > 0)
    mkdirSync(join(lower, "common"), { recursive: true });
  for (const move of plan.moves) {
    renameSync(move.dir.from, move.dir.to);
    renameSync(move.manifest.from, move.manifest.to);
  }
};
