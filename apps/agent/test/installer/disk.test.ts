import { describe, expect, it } from "bun:test";
import {
  chmodSync,
  closeSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { downloadingBytes } from "../../src/Installer";
import {
  applyPromotion,
  planPromotion,
  updateLibraryOnLaunch,
} from "../../src/installer/disk";
import { acf, installed, tree, updatedOnLaunch, write } from "./harness";

/** Разреженный файл: один байт в конце, `size` — `apparent` байт. */
const writeSparse = (path: string, apparent: number) => {
  const fd = openSync(path, "w");
  try {
    writeSync(fd, "x", apparent - 1);
  } finally {
    closeSync(fd);
  }
};

/** ФС под `tmpdir()` хранит разреженные файлы без выделения всего размера. */
const sparseSupported = (() => {
  const dir = mkdtempSync(join(tmpdir(), "cg-sparse-probe-"));
  try {
    const path = join(dir, "probe");
    writeSparse(path, 64 * 1024 * 1024);
    const stat = statSync(path);
    return stat.blocks * 512 < stat.size;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
})();

describe("downloadingBytes", () => {
  it("sums allocated bytes of files under the dir and is 0 without it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cg-downloading-"));
    try {
      expect(
        await Effect.runPromise(downloadingBytes(join(dir, "missing"))),
      ).toBe(0);
      write(dir, { "a.bin": "x".repeat(5), "sub/b.bin": "x".repeat(7) });
      // Выделяется блоками: не меньше записанного.
      expect(
        await Effect.runPromise(downloadingBytes(dir)),
      ).toBeGreaterThanOrEqual(12);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Если ФС выделяет разреженному файлу весь размер, проверять нечего.
  it.skipIf(!sparseSupported)(
    "counts a preallocated sparse file by allocated, not apparent size",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cg-downloading-"));
      try {
        const apparent = 64 * 1024 * 1024;
        writeSparse(join(dir, "big.bin"), apparent);
        expect(statSync(join(dir, "big.bin")).size).toBe(apparent);
        expect(await Effect.runPromise(downloadingBytes(dir))).toBeLessThan(
          apparent / 16,
        );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("updateLibraryOnLaunch", () => {
  const withLibrary = (
    files: Record<string, string>,
    body: (dir: string, read: (appId: number) => string) => void,
  ) => {
    const dir = mkdtempSync(join(tmpdir(), "cg-library-"));
    try {
      write(dir, files);
      body(dir, (appId) =>
        readFileSync(join(dir, `appmanifest_${appId}.acf`), "utf8"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const game = (appId: number, behavior: string) =>
    acf({
      appid: String(appId),
      installdir: `Game ${appId}`,
      StateFlags: "4",
      AutoUpdateBehavior: behavior,
    });

  it("only the update behaviour of games changes", () =>
    withLibrary(
      {
        "appmanifest_10.acf": game(10, "0"),
        "appmanifest_20.acf": installed(20, "No Field"),
        "appmanifest_30.acf": game(30, "1"),
      },
      (dir, read) => {
        chmodSync(join(dir, "appmanifest_10.acf"), 0o640);
        expect(updateLibraryOnLaunch(dir)).toEqual([10, 20]);
        expect(read(10)).toBe(game(10, "1"));
        expect(statSync(join(dir, "appmanifest_10.acf")).mode & 0o777).toBe(
          0o640,
        );
        expect(read(20)).toContain('"AutoUpdateBehavior"\t\t"1"');
        expect(read(30)).toBe(game(30, "1"));
        expect(updateLibraryOnLaunch(dir)).toEqual([]);
        expect(readdirSync(dir).sort()).toEqual([
          "appmanifest_10.acf",
          "appmanifest_20.acf",
          "appmanifest_30.acf",
        ]);
      },
    ));

  it("runtimes, broken manifests and an absent library are left alone", () => {
    const files = {
      "appmanifest_1.acf": installed(1, "SteamLinuxRuntime_4"),
      "appmanifest_2.acf": installed(2, "Proton - Experimental"),
      "appmanifest_3.acf": installed(3, "Steamworks Shared"),
      "appmanifest_4.acf": '"AppState"\n{\n\t"appid"',
    };
    withLibrary(files, (dir, read) => {
      expect(updateLibraryOnLaunch(dir)).toEqual([]);
      expect(
        Object.fromEntries(
          [1, 2, 3, 4].map((id) => [`appmanifest_${id}.acf`, read(id)]),
        ),
      ).toEqual(files);
      expect(updateLibraryOnLaunch(join(dir, "absent"))).toEqual([]);
    });
  });
});

describe("planPromotion", () => {
  const withDirs = (body: (upper: string, lower: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), "cg-promotion-"));
    try {
      write(dir, { "upper/x": "", "lower/x": "" });
      body(join(dir, "upper"), join(dir, "lower"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  /** Часть чужого приложения: «установлено» и «Shared Only». */
  const part = (appId: number, installdir: string) =>
    installed(appId, installdir, { StateFlags: "68" });

  it("parts of other apps move with the game, several from one folder", () =>
    withDirs((upper, lower) => {
      write(upper, {
        "appmanifest_220.acf": installed(220, "220"),
        "appmanifest_380.acf": part(380, "Half-Life 2"),
        "appmanifest_420.acf": part(420, "Half-Life 2"),
        "common/220/hl2_linux": "game",
        "common/Half-Life 2/episodic/ep1.vpk": "one",
        "common/Half-Life 2/ep2/ep2.vpk": "two",
      });
      const plan = planPromotion(upper, lower);
      expect(plan.moves.map(({ appId, part }) => [appId, part])).toEqual([
        [220, false],
        [380, true],
        [420, true],
      ]);
      applyPromotion(plan, lower);
      expect(tree(lower)).toEqual([
        `appmanifest_220.acf=${updatedOnLaunch(installed(220, "220"))}`,
        `appmanifest_380.acf=${updatedOnLaunch(part(380, "Half-Life 2"))}`,
        `appmanifest_420.acf=${updatedOnLaunch(part(420, "Half-Life 2"))}`,
        "common/",
        "common/220/",
        "common/220/hl2_linux=game",
        "common/Half-Life 2/",
        "common/Half-Life 2/ep2/",
        "common/Half-Life 2/ep2/ep2.vpk=two",
        "common/Half-Life 2/episodic/",
        "common/Half-Life 2/episodic/ep1.vpk=one",
        "x=",
      ]);
    }));

  it("a game installed on its own replaces its part in the library", () =>
    withDirs((upper, lower) => {
      write(lower, {
        "appmanifest_380.acf": part(380, "Half-Life 2"),
        "common/Half-Life 2/episodic/ep1.vpk": "one",
      });
      write(upper, {
        "appmanifest_380.acf": installed(380, "380"),
        "common/380/hl2": "game",
      });
      const plan = planPromotion(upper, lower);
      expect(plan.existing).toEqual([]);
      applyPromotion(plan, lower);
      expect(tree(lower)).toContain("common/380/hl2=game");
      expect(readFileSync(join(lower, "appmanifest_380.acf"), "utf8")).toBe(
        updatedOnLaunch(installed(380, "380")),
      );
    }));

  it("an unfinished part and a second game in the same folder stay behind", () =>
    withDirs((upper, lower) => {
      write(upper, {
        "appmanifest_10.acf": installed(10, "Same"),
        "appmanifest_20.acf": installed(20, "Same"),
        "appmanifest_30.acf": installed(30, "Half", { StateFlags: "1090" }),
        "common/Same/a": "a",
        "common/Half/b": "b",
      });
      expect(
        planPromotion(upper, lower).moves.map((move) => move.appId),
      ).toEqual([10]);
    }));
});
