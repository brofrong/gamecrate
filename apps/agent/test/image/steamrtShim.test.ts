import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Подмена рантайма steamwebhelper: в контейнере её зовёт steamwebhelper.sh. */
const shim = join(
  import.meta.dir,
  "../../../../images/session/steamrt/_v2-entry-point",
);

let dir: string;

const script = (name: string, body: string) => {
  writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-steamrt-"));
  mkdirSync(join(dir, "stock"));
  script(
    "stock/_v2-entry-point",
    'echo "stock [${GDK_DISABLE-unset}] $STEAM_RUNTIME_STEAMRT $*"',
  );
  script(
    "steamwebhelper",
    'echo "direct [${LD_LIBRARY_PATH-unset}] [${STEAM_RUNTIME_LIBRARY_PATH-unset}] [${GDK_DISABLE-unset}] $*"',
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = (ldd: string, args: ReadonlyArray<string>) => {
  script("ldd", ldd);
  const result = Bun.spawnSync(["bash", shim, ...args], {
    cwd: dir,
    env: {
      PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: dir,
      CG_STEAMRT_STOCK: join(dir, "stock"),
      LD_LIBRARY_PATH: "/steam-runtime",
      STEAM_RUNTIME_LIBRARY_PATH: "/steam-runtime",
    },
  });
  return result.stdout.toString().trim();
};

const ARGS = ["--verb=run", "--", "./steamwebhelper", "-lang=en_US", "a b"];

describe("steamrt shim", () => {
  it("runs steamwebhelper directly without the Steam runtime paths", () => {
    expect(run("echo 'libnss3.so => /usr/lib/libnss3.so'", ARGS)).toBe(
      "direct [unset] [unset] [gl,vulkan] -lang=en_US a b",
    );
  });

  it("falls back to the stock runtime with the same arguments", () => {
    const stock = `stock [unset] ${join(dir, "stock")} ${ARGS.join(" ")}`;
    expect(run("echo 'libnew.so.1 => not found'", ARGS)).toBe(stock);
    expect(run("exit 1", ARGS)).toBe(stock);
    expect(run("exit 0", ["--verb=run", "./steamwebhelper"])).toBe(
      `stock [unset] ${join(dir, "stock")} --verb=run ./steamwebhelper`,
    );
  });
});
