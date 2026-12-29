import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPath, parseVdf } from "../../src/steam/vdf";

const script = join(
  import.meta.dir,
  "../../../../images/session/cg-redist-fit",
);

let steam: string;
beforeEach(() => {
  steam = mkdtempSync(join(tmpdir(), "cg-redist-fit-"));
  mkdirSync(join(steam, "steamapps"));
  mkdirSync(join(steam, "appcache/appinfo"), { recursive: true });
});
afterEach(() => rmSync(steam, { recursive: true, force: true }));

const REDIST = "appmanifest_228980.acf";
const write = (name: string, text: string) =>
  writeFileSync(join(steam, "steamapps", name), text);

const redist = (...depots: ReadonlyArray<string>) =>
  write(
    REDIST,
    `"AppState"
{
	"appid"		"228980"
	"StateFlags"		"4"
	"InstalledDepots"
	{
${depots
  .map(
    (depot) => `		"${depot}"
		{
			"manifest"		"3966345552745568756"
			"size"		"13699237"
		}
`,
  )
  .join("")}	}
	"InstallScripts"
	{
${depots.map((depot) => `		"${depot}"		"_CommonRedist\\\\vcredist\\\\${depot}\\\\installscript.vdf"\n`).join("")}	}
	"UserConfig"
	{
	}
}
`,
  );

const game = (appId: number, ...shared: ReadonlyArray<string>) =>
  write(
    `appmanifest_${appId}.acf`,
    `"AppState"
{
	"appid"		"${appId}"
	"InstalledDepots"
	{
		"${appId + 1}"
		{
			"manifest"		"1"
			"size"		"2"
		}
	}
	"SharedDepots"
	{
${shared.map((depot) => `		"${depot}"		"228980"\n`).join("")}		"381"		"380"
	}
}
`,
  );

const fit = () => {
  const result = Bun.spawnSync(["python3", script, steam]);
  expect(result.exitCode).toBe(0);
  const manifest = parseVdf(
    readFileSync(join(steam, "steamapps", REDIST), "utf8"),
  );
  const keys = (name: string) => {
    const section = getPath(manifest, ["AppState", name]);
    return typeof section === "object" ? section.map(({ key }) => key) : [];
  };
  expect(keys("InstallScripts")).toEqual(keys("InstalledDepots"));
  expect(getPath(manifest, ["AppState", "StateFlags"])).toBe("4");
  expect(getPath(manifest, ["AppState", "UserConfig"])).toBeDefined();
  return keys("InstalledDepots");
};

describe("cg-redist-fit", () => {
  it("keeps only the depots the installed games share", () => {
    redist("228985", "228988", "228989", "228990");
    game(1167630, "228989");
    game(1091500, "228988", "228983");
    expect(fit()).toEqual(["228988", "228989"]);
  });

  it("without the app info cache Steam wants none of them", () => {
    rmSync(join(steam, "appcache/appinfo"), { recursive: true });
    redist("228985", "228989");
    game(1167630, "228989");
    expect(fit()).toEqual([]);
  });

  it("knows the cache of the older client", () => {
    rmSync(join(steam, "appcache/appinfo"), { recursive: true });
    writeFileSync(join(steam, "appcache/appinfo.vdf"), "cache");
    redist("228989");
    game(1167630, "228989");
    expect(fit()).toEqual(["228989"]);
  });

  it("does not touch a manifest that already fits", () => {
    redist("228989");
    game(1167630, "228988", "228989");
    const path = join(steam, "steamapps", REDIST);
    const before = statSync(path).mtimeMs;
    expect(fit()).toEqual(["228989"]);
    expect(statSync(path).mtimeMs).toBe(before);
  });

  it("without the redistributables there is nothing to do", () => {
    game(1167630, "228989");
    expect(Bun.spawnSync(["python3", script, steam]).exitCode).toBe(0);
  });
});
