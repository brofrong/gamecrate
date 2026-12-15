import { afterAll, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OwnArchiveFormat } from "@cg/rpc";
import { Effect } from "effect";
import {
  runScript,
  tarListBytes,
  unpackArgv,
  unpackedBytes,
} from "../../src/ownGames/archive";
import { hasTool, pack, writeTree } from "./fixtures";

const root = mkdtempSync(join(tmpdir(), "cg-own-archive-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("runScript", () => {
  it("cds into the file's folder and execs it with args", () => {
    expect(runScript("bin/game --x")).toBe(
      '#!/bin/sh\ncd "$(dirname "$0")/bin" && exec ./game --x "$@"\n',
    );
  });

  it("a file in the package root needs no folder", () => {
    expect(runScript("  Game.x86_64  ")).toBe(
      '#!/bin/sh\ncd "$(dirname "$0")" && exec ./Game.x86_64 "$@"\n',
    );
  });

  it("quotes a path with shell characters, args stay as written", () => {
    const script = runScript(`we'ird$(id)/ga"me\`x --fullscreen  -w 1280`);
    expect(script).toBe(
      `#!/bin/sh\ncd "$(dirname "$0")"/'we'\\''ird$(id)' && exec ./'ga"me\`x' --fullscreen  -w 1280 "$@"\n`,
    );
  });

  it("the quoted script runs the file literally and passes args", () => {
    const dir = join(root, "quoted");
    writeTree(dir, {
      "we'ird$(id)/ga\"me": {
        content: '#!/bin/sh\nprintf "%s|" "$@"\n',
        mode: 0o755,
      },
    });
    writeFileSync(join(dir, "run"), runScript(`we'ird$(id)/ga"me --x`), {
      mode: 0o755,
    });
    // Подстановка `$(id)` увела бы `cd` в несуществующий каталог: вывода бы не было.
    const result = Bun.spawnSync([join(dir, "run"), "a b", "c"], {
      cwd: root,
    });
    expect(result.stdout.toString()).toBe("--x|a b|c|");
  });

  it("whitespace-only command is a defect, never a bare exec", () => {
    expect(() => runScript("   ")).toThrow();
  });
});

describe("unpackArgv", () => {
  it("uses the tool of each format", () => {
    expect(unpackArgv("tar.gz", "/s/a", "/d")).toEqual([
      "tar",
      "-xzf",
      "/s/a",
      "-C",
      "/d",
    ]);
    expect(unpackArgv("tar.zst", "/s/a", "/d")).toEqual([
      "tar",
      "--zstd",
      "-xf",
      "/s/a",
      "-C",
      "/d",
    ]);
    expect(unpackArgv("zip", "/s/a", "/d")).toEqual([
      "unzip",
      "-q",
      "/s/a",
      "-d",
      "/d",
    ]);
  });
});

describe("tarListBytes", () => {
  it("sums regular files of GNU tar listing", () => {
    const listing = [
      "drwxr-xr-x 1000/1000         0 2026-12-14 17:19 Game/",
      "-rwxr-xr-x 1000/1000        18 2026-12-14 17:19 Game/run",
      "-rw-r--r-- 1000/1000  10737418240 2026-12-14 17:19 Game/data with space.pak",
      "lrwxrwxrwx 1000/1000         0 2026-12-14 17:19 Game/lib.so -> lib.so.1",
      "hrw-r--r-- 1000/1000         0 2026-12-14 17:19 Game/copy link to Game/run",
      "",
    ].join("\n");
    expect(tarListBytes(listing)).toBe(18 + 10737418240);
  });

  it("sums regular files of bsdtar listing", () => {
    const listing = [
      "drwxr-xr-x  0 501    20          0 Dec 14 17:19 Game/",
      "-rwxr-xr-x  0 501    20         18 Dec 14 17:19 Game/run",
      "-rw-r--r--  0 501    20          5 Dec 14 17:19 Game/bin/game",
    ].join("\n");
    expect(tarListBytes(listing)).toBe(23);
  });
});

const formats: ReadonlyArray<{
  readonly format: OwnArchiveFormat;
  readonly tool: string;
}> = [
  { format: "tar.gz", tool: "tar" },
  { format: "tar.zst", tool: "zstd" },
  { format: "zip", tool: "unzip" },
];

describe("unpackedBytes", () => {
  for (const { format, tool } of formats)
    it.skipIf(!hasTool(tool))(
      `sums file sizes of a real ${format}`,
      async () => {
        const src = join(root, `src-${format}`);
        writeTree(src, {
          "Game/run": { content: "#!/bin/sh\n", mode: 0o755 },
          "Game/data/a b.bin": { content: "x".repeat(1000) },
          "readme.txt": { content: "hello" },
        });
        const archive = join(root, `a.${format}`);
        pack(format, src, archive);
        expect(await Effect.runPromise(unpackedBytes(archive, format))).toBe(
          10 + 1000 + 5,
        );
      },
    );

  it("a broken archive is a PlaceError", async () => {
    const dir = join(root, "broken");
    mkdirSync(dir);
    const archive = join(dir, "a.tar.gz");
    writeFileSync(archive, "not an archive");
    const error = await Effect.runPromise(
      Effect.flip(unpackedBytes(archive, "tar.gz")),
    );
    expect(error._tag).toBe("PlaceError");
    expect(error.reason).toStartWith("Архив не читается");
  });
});
