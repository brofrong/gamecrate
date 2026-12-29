import { afterEach, beforeEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Option, References } from "effect";
import { keepToolUpdates } from "../../src/installer/toolUpdates";
import { LIBRARY_TOOL, readTool, REDIST_TOOL } from "../../src/SteamTools";
import { testConfig } from "../fakes";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-kept-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const DIR = "Tool";
const kept = () => join(root, ".kept-tools");
const put = (
  steamapps: string,
  appId: number,
  build: string,
  depots: ReadonlyArray<string>,
) => {
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(steamapps, path)), { recursive: true });
    writeFileSync(join(steamapps, path), text);
  };
  write(
    `appmanifest_${appId}.acf`,
    `"AppState"\n{\n"appid" "${appId}"\n"StateFlags" "4"\n"installdir" "${DIR}"\n"buildid" "${build}"\n"InstalledDepots"\n{\n${depots.map((id) => `"${id}" { "manifest" "1" }\n`).join("")}}\n}\n`,
  );
  for (const depot of depots)
    write(`common/${DIR}/vcredist/${depot}/setup.exe`, build);
};

const keep = (appId: number) => {
  const upper = join(root, "upper");
  return Effect.runPromise(
    keepToolUpdates(
      testConfig({ installScratchDir: Option.some(root) }),
      upper,
      [{ appId, dirName: DIR }],
    ).pipe(Effect.provideService(References.MinimumLogLevel, "None")),
  );
};
const fromInstall = (appId: number, build: string, depots: Array<string>) =>
  put(join(root, "upper", ".cg-runtime"), appId, build, depots);
const setup = (depot: string) =>
  join(kept(), "common", DIR, "vcredist", depot, "setup.exe");

it("the next install adds its redistributables to the kept ones", async () => {
  put(kept(), REDIST_TOOL, "9", ["1", "2"]);
  fromInstall(REDIST_TOOL, "10", ["2", "3"]);
  await keep(REDIST_TOOL);
  expect(readTool(kept(), REDIST_TOOL)).toEqual({
    buildId: "10",
    depots: ["1", "2", "3"],
    dirName: DIR,
  });
  expect(readFileSync(setup("1"), "utf8")).toBe("9");
  expect(readFileSync(setup("2"), "utf8")).toBe("10");
});

it("a newer Proton runtime replaces the kept one as a whole", async () => {
  put(kept(), LIBRARY_TOOL, "9", ["1", "2"]);
  fromInstall(LIBRARY_TOOL, "10", ["2"]);
  await keep(LIBRARY_TOOL);
  expect(readTool(kept(), LIBRARY_TOOL)?.depots).toEqual(["2"]);
  expect(existsSync(setup("1"))).toBe(false);
});
