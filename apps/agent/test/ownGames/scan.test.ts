// Сканирование пакетов своих игр в `GAMES_DIR`.
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "bun:test";
import { Effect, Logger } from "effect";
import {
  OWN_GAME_LABEL,
  OWN_GAME_MOUNT,
  OWN_GAME_RUN,
  ownGameDir,
  scanOwnGames,
  scanSharedOwnGames,
} from "../../src/ownGames/scan";
import { type ShareCommandShape, ShareError } from "../../src/SharedLibrary";
import { syncShare } from "../installer/harness";

/** Пакет `<gamesDir>/<slug>/<version>/run` с заданным режимом (по умолчанию исполняемый). */
const writePackage = (
  gamesDir: string,
  slug: string,
  version: string,
  mode = 0o755,
) => {
  const dir = join(gamesDir, slug, version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "run"), "#!/bin/sh\n");
  chmodSync(join(dir, "run"), mode);
};

describe("scanOwnGames", () => {
  it("lists slug/version dirs with executable run", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cg-own-games-"));
    try {
      writePackage(dir, "soh", "9.3.1-1");
      expect(scanOwnGames(dir)).toEqual([{ slug: "soh", version: "9.3.1-1" }]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("skips build dirs, non-executable run and bad names", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cg-own-games-"));
    try {
      // Недособранная версия — каталог с точкой, не проходит OwnGameVersion.
      mkdirSync(join(dir, "soh", ".build-9.3.2"), { recursive: true });
      writeFileSync(join(dir, "soh", ".build-9.3.2", "run"), "#!/bin/sh\n");
      chmodSync(join(dir, "soh", ".build-9.3.2", "run"), 0o755);
      // run не исполняемый.
      writePackage(dir, "soh", "x", 0o644);
      // Плохое имя слага (заглавные буквы).
      writePackage(dir, "Bad_Slug", "1");
      expect(scanOwnGames(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("sorts by slug then version", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cg-own-games-"));
    try {
      writePackage(dir, "zelda", "1.0.0");
      writePackage(dir, "soh", "2.0.0");
      writePackage(dir, "soh", "1.0.0");
      expect(scanOwnGames(dir)).toEqual([
        { slug: "soh", version: "1.0.0" },
        { slug: "soh", version: "2.0.0" },
        { slug: "zelda", version: "1.0.0" },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("missing GAMES_DIR — empty list", async () => {
    expect(scanOwnGames("/nonexistent/path/for/own-games-test")).toEqual([]);
  });
});

describe("scanSharedOwnGames", () => {
  // Сбой на NFS `hard` — это зависший в ядре вызов: продолжать скан значит
  // оставить по зависшему вызову на каждый следующий каталог.
  it("первая ошибка хранилища останавливает скан: пакетов нет, дальше не идёт", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cg-own-games-"));
    try {
      const root = join(dir, "own-games");
      writePackage(root, "a", "1");
      writePackage(root, "b", "1");
      writePackage(root, "c", "1");
      const calls: Array<string> = [];
      const share: ShareCommandShape = {
        ...syncShare,
        list: (path) =>
          Effect.suspend(() => {
            calls.push(path);
            return path === root
              ? syncShare.list(path)
              : Effect.fail(new ShareError({ message: `timed out: ${path}` }));
          }),
        exists: (path) =>
          Effect.suspend(() => {
            calls.push(path);
            return syncShare.exists(path);
          }),
      };
      const logs: Array<string> = [];
      const packages = await Effect.runPromise(
        scanSharedOwnGames(share, dir).pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(
                ({ message }) => void logs.push(Bun.inspect(message)),
              ),
            ]),
          ),
        ),
      );
      expect(packages).toEqual([]);
      expect(logs.join("\n")).toContain("Scanning shared own games failed");
      expect(logs.join("\n")).toContain("timed out");
      // Порядок readdir зависит от ФС: важно, что после сбоя вызовов нет.
      expect(calls).toHaveLength(2);
      expect(calls[0]).toBe(root);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/** Как настоящее хранилище: `readdir` и `lstat` через файл дают ENOTDIR, а не пустоту. */
const fsLikeShare: ShareCommandShape = {
  ...syncShare,
  list: (path) =>
    Effect.try({
      try: () => readdirSync(path),
      catch: (error) =>
        new ShareError({
          message: String(error),
          code: (error as { code?: string }).code ?? "",
        }),
    }),
  exists: (path) =>
    Effect.try({
      try: () => (lstatSync(path), true),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) => {
        const code = (error as { code?: string }).code ?? "";
        return code === "ENOENT"
          ? Effect.succeed(false)
          : Effect.fail(new ShareError({ message: String(error), code }));
      }),
    ),
};

describe("scanSharedOwnGames: посторонние файлы", () => {
  it("файл с именем-slug или версией пропускается, остальные пакеты видны", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cg-own-games-"));
    try {
      const root = join(dir, "own-games");
      writePackage(root, "a", "1");
      writePackage(root, "c", "1");
      writeFileSync(join(root, "b"), "не каталог");
      writeFileSync(join(root, "c", "2"), "не каталог");
      const packages = await Effect.runPromise(
        scanSharedOwnGames(fsLikeShare, dir),
      );
      expect(packages).toEqual([
        { slug: "a", version: "1" },
        { slug: "c", version: "1" },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("ownGameDir", () => {
  it("joins gamesDir, slug and version", () => {
    expect(
      ownGameDir("/raid/cloud-gaming/games", {
        slug: "soh",
        version: "9.3.1-1",
      }),
    ).toBe("/raid/cloud-gaming/games/soh/9.3.1-1");
  });
});

describe("constants", () => {
  it("mount, run and label", () => {
    expect(OWN_GAME_MOUNT).toBe("/opt/cg-game");
    expect(OWN_GAME_RUN).toBe("/opt/cg-game/run");
    expect(OWN_GAME_LABEL).toBe("cg.own-game");
  });
});
