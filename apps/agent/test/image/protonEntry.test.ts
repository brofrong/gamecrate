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

/** Лежит в сессии на месте `_v2-entry-point` рантайма Proton. */
const entry = join(
  import.meta.dir,
  "../../../../images/session/cg-proton-entry",
);

let dir: string;
let proton: string;

const script = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-proton-"));
  proton = join(dir, "Proton - Experimental");
  for (const arch of ["x86_64", "i386"]) {
    const unix = join(proton, `files/lib/wine/${arch}-unix`);
    mkdirSync(unix, { recursive: true });
    writeFileSync(join(unix, "win32u.so"), "\0libfreetype.so.6\0");
    writeFileSync(join(unix, "winepulse.so"), "\0libpulse.so.0\0");
  }
  script(join(dir, "stock"), 'echo "stock $*"');
  script(join(dir, "ready"), 'echo "check $*"; exit "${READY:-1}"');
  script(
    join(proton, "proton"),
    'echo "direct [${LD_LIBRARY_PATH-unset}] $*"; exit 7',
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Вывод `ldconfig -p`. */
const LIBRARIES = ["libfreetype.so.6", "libpulse.so.0"].flatMap((name) => [
  `\t${name} (libc6,x86-64) => /lib/x86_64-linux-gnu/${name}`,
  `\t${name} (libc6) => /lib/i386-linux-gnu/${name}`,
]);

const run = (
  ldd: string,
  command: ReadonlyArray<string>,
  env: Record<string, string> = {},
  cache = LIBRARIES.join("\n"),
) => {
  script(join(dir, "ldd"), ldd);
  script(join(dir, "ldconfig"), `cat <<'EOF'\n${cache}\nEOF`);
  const path = `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`;
  const result = Bun.spawnSync(
    ["bash", entry, "--verb=run", "--", ...command],
    {
      env: {
        PATH: path,
        SYSTEM_PATH: path,
        CG_PROTON_STOCK: join(dir, "stock"),
        CG_REDIST_READY: join(dir, "ready"),
        LD_LIBRARY_PATH: "/steam-runtime",
        ...env,
      },
    },
  );
  return { out: result.stdout.toString().trim(), code: result.exitCode };
};

const FOUND = "echo 'libc.so.6 => /usr/lib/libc.so.6'";
const game = () => [join(proton, "proton"), "waitforexitandrun", "a b.exe"];

describe("cg-proton-entry", () => {
  it("runs Proton on the image libraries, keeping its exit code", () => {
    expect(run(FOUND, game())).toEqual({
      out: "direct [unset] waitforexitandrun a b.exe",
      code: 7,
    });
  });

  it("falls back to the stock runtime when libraries are missing", () => {
    const stock = `stock --verb=run -- ${game().join(" ")}`;
    expect(run("echo 'libnew.so.1 => not found'", game()).out).toBe(stock);
    expect(run("exit 1", game()).out).toBe(stock);
  });

  it("falls back when a library Wine opens by name is missing for one arch", () => {
    for (const lost of LIBRARIES)
      expect(
        run(
          FOUND,
          game(),
          {},
          LIBRARIES.filter((line) => line !== lost).join("\n"),
        ).out,
      ).toBe(`stock --verb=run -- ${game().join(" ")}`);
  });

  it("libraries bundled with Proton need not be in the image", () => {
    const own = join(proton, "files/lib/i386-linux-gnu");
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, "libpulse.so.0"), "");
    const cache = LIBRARIES.filter(
      (line) => !line.includes("i386-linux-gnu/libpulse"),
    ).join("\n");
    expect(run(FOUND, game(), {}, cache).code).toBe(7);
  });

  it("keeps other commands in the stock runtime", () => {
    expect(run(FOUND, ["sh", "-c", "true"]).out).toBe(
      "stock --verb=run -- sh -c true",
    );
  });

  it("skips the redist evaluator only when the check passes", () => {
    const evaluator = [
      join(proton, "proton"),
      "run",
      "/steam/iscriptevaluator.exe",
      "legacycompat\\evaluatorscript_1.vdf",
    ];
    const check = `check ${evaluator.join(" ")}`;
    expect(run(FOUND, evaluator, { READY: "0" })).toEqual({
      out: check,
      code: 0,
    });
    expect(run(FOUND, evaluator).out).toBe(
      `${check}\ndirect [unset] ${evaluator.slice(1).join(" ")}`,
    );
  });
});
