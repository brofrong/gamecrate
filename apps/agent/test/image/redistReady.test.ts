import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(
  import.meta.dir,
  "../../../../images/session/cg-redist-ready",
);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-redist-"));
  mkdirSync(join(dir, "legacycompat"));
  mkdirSync(join(dir, "prefix/pfx"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const step = (name: string, extra = "") => `"${name}"
{
  "hasrunkey"  "HKEY_LOCAL_MACHINE\\\\Software\\\\Valve\\\\Steam\\\\Apps\\\\CommonRedist\\\\vcredist\\\\2022"
  "process 1"  "%INSTALLDIR%\\\\_CommonRedist\\\\vcredist\\\\2022\\\\VC_redist.x64.exe"
  "command 1"  "/quiet /norestart"
  "nocleanup"  "1"
  ${extra}
}`;

const evaluator = (
  steps: string,
  { mode = "1", action = "run process" } = {},
) => `"evaluatorscript"
{
  "0"
  {
    "appid"  "228980"
    "mode"  "${mode}"
    "language"  "english"
    "install_path"  "/steamapps/common/Steamworks Shared"
    "SteamID"  "1"
    "compat_installscript" { "${action}" { ${steps} } }
  }
}`;

const REGISTRY = `WINE REGISTRY Version 2

[Software\\\\Valve\\\\Steam\\\\Apps\\\\CommonRedist\\\\vcredist\\\\2022] 1797948996
"arm64 14.52.37025.0"=dword:00000001

[Software\\\\Wow6432Node\\\\Valve\\\\Steam\\\\Apps\\\\CommonRedist\\\\vcredist\\\\2022] 1797948996
#time=1dd921f0e155eb6
"x64 14.52.37025.0"=dword:00000001
"x86 14.52.37025.0"=dword:00000001
"x86 14.40.0.0"=dword:00000000
`;

const OS64 = '"requirement_os" { "is64bitwindows" "1" }';

const ready = (
  vdf: string | undefined,
  {
    registry = REGISTRY as string | null,
    args = [
      "--verb=run",
      "--",
      "/tools/proton",
      "run",
      "/steam/legacycompat/iscriptevaluator.exe",
      "legacycompat\\evaluatorscript_210970.vdf",
    ],
  } = {},
) => {
  if (vdf !== undefined)
    writeFileSync(join(dir, "legacycompat/evaluatorscript_210970.vdf"), vdf);
  if (registry !== null)
    writeFileSync(join(dir, "prefix/pfx/system.reg"), registry);
  return Bun.spawnSync(["python3", script, ...args], {
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      CG_STEAM_DIR: dir,
      STEAM_COMPAT_DATA_PATH: join(dir, "prefix"),
    },
  }).exitCode;
};

describe("cg-redist-ready", () => {
  it("skips the evaluator when every mark is in the prefix", () => {
    expect(
      ready(
        evaluator(
          `${step("x86 14.52.37025.0")} ${step("x64 14.52.37025.0", OS64)}`,
        ),
      ),
    ).toBe(0);
  });

  it("runs the evaluator when a mark is missing, zero or outside Wow6432Node", () => {
    for (const name of [
      "x64 14.60.0.0",
      "x86 14.40.0.0",
      "arm64 14.52.37025.0",
    ])
      expect(
        ready(evaluator(`${step("x64 14.52.37025.0")} ${step(name)}`)),
      ).toBe(1);
  });

  it("runs the evaluator for scripts it does not fully understand", () => {
    const known = step("x64 14.52.37025.0");
    expect(ready(evaluator(known, { mode: "2" }))).toBe(1);
    expect(ready(evaluator(known, { action: "registry" }))).toBe(1);
    expect(
      ready(evaluator(step("x64 14.52.37025.0", '"minimumhasrunvalue" "2"'))),
    ).toBe(1);
    expect(ready(evaluator(""))).toBe(1);
    expect(ready('"evaluatorscript" {')).toBe(1);
    expect(ready(undefined)).toBe(1);
  });

  it("does not touch other commands or a prefix without a registry", () => {
    const vdf = evaluator(step("x64 14.52.37025.0"));
    expect(ready(vdf, { registry: null })).toBe(1);
    expect(
      ready(vdf, { args: ["--", "/tools/proton", "run", "game.exe"] }),
    ).toBe(1);
    expect(
      ready(vdf, {
        args: ["/steam/iscriptevaluator.exe", "--get-current-step", "210970"],
      }),
    ).toBe(1);
  });
});
