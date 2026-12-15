// Настоящие архивы пакетов из временного дерева: тем же tar/zip, что и у админа.
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OwnArchiveFormat } from "@cg/rpc";

export const hasTool = (name: string) => Bun.which(name) !== null;

/** Путь → содержимое; `mode` по умолчанию 0644. */
export interface TreeFile {
  readonly content: string;
  readonly mode?: number;
}

export const writeTree = (
  dir: string,
  files: Readonly<Record<string, TreeFile>>,
) => {
  for (const [path, file] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, file.content);
    chmodSync(full, file.mode ?? 0o644);
  }
};

const spawn = (argv: ReadonlyArray<string>, cwd: string) => {
  // Без COPYFILE_DISABLE tar на macOS кладёт в архив `._*` с расширенными атрибутами.
  const result = Bun.spawnSync([...argv], {
    cwd,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stderr: "pipe",
  });
  if (result.exitCode !== 0)
    throw new Error(`${argv[0]}: ${result.stderr.toString()}`);
};

/** Архив из содержимого `src` (без самого `src`) в `out`. */
export const pack = (format: OwnArchiveFormat, src: string, out: string) => {
  const entries = readdirSync(src);
  if (format === "zip") spawn(["zip", "-qry", out, ...entries], src);
  else if (format === "tar.gz") spawn(["tar", "-czf", out, ...entries], src);
  else spawn(["tar", "--zstd", "-cf", out, ...entries], src);
};

export const sha256Hex = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
