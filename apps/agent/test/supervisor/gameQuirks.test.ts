// Особые условия отдельных игр: версия для Windows вместо сломанной для Linux, переменные окружения.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { LOGIN_FILES } from "../../src/steam/loginSeed";
import { findTarEntry } from "../tar";
import { type Fake, run, sessionSpecs, start } from "./harness";

const TOMB_RAIDER = 203160;
let dir: string;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const installed = (appId: number, files: Record<string, string>) => {
  const steamapps = join(dir, "library", "steamapps");
  write(
    join(steamapps, `appmanifest_${appId}.acf`),
    `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"installdir"\t\t"Game"\n}\n`,
  );
  for (const [name, text] of Object.entries(files))
    write(join(steamapps, "common/Game", name), text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-quirks-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Последний `config.vdf`, положенный в контейнер. */
const steamConfig = (fake: Fake) =>
  fake.state.put
    .flatMap(({ tar }) => findTarEntry(tar, "config.vdf") ?? [])
    .map((bytes) => new TextDecoder().decode(bytes))
    .join("\n");

const session = (
  appId: number,
  check: (fake: Fake) => void,
  setup: (fake: Fake) => void = () => {},
) =>
  run(
    (h) =>
      Effect.gen(function* () {
        yield* h.supervisor.handle({ ...start, appId });
        yield* h.tick("0 seconds");
        expect(sessionSpecs(h.fake)).toHaveLength(1);
        check(h.fake);
      }),
    setup,
    { config: { libraryDir: join(dir, "library") } },
  );

describe("game quirks", () => {
  it("a game with a broken Linux version runs with Proton", () => {
    installed(TOMB_RAIDER, { "TombRaider.exe": "MZ" });
    return session(TOMB_RAIDER, (fake) =>
      expect(steamConfig(fake)).toMatch(
        /"CompatToolMapping"\s*{\s*"203160"\s*{\s*"name"\s*"proton_experimental"/,
      ),
    );
  });

  it("its Linux version from an old install is not downloaded again", () => {
    installed(TOMB_RAIDER, { TombRaider: "\u007fELF" });
    return session(
      TOMB_RAIDER,
      (fake) => expect(steamConfig(fake)).not.toContain('"203160"'),
      (fake) => {
        fake.state.home[`/home/ubuntu/${LOGIN_FILES.config}`] =
          `"InstallConfigStore" { "Software" { "Valve" { "Steam" { "CompatToolMapping" { "570" { "name" "proton_9" } } } } } }`;
      },
    );
  });

  it("other games are left to Steam", () => {
    installed(start.appId, { "Game.exe": "MZ" });
    return session(start.appId, (fake) =>
      expect(steamConfig(fake)).not.toContain("CompatToolMapping"),
    );
  });

  it("Cyberpunk 2077 runs without the extension its driver crashes on", () =>
    session(1091500, (fake) =>
      expect(sessionSpecs(fake)[0]?.env.VKD3D_DISABLE_EXTENSIONS).toBe(
        "VK_EXT_descriptor_heap",
      ),
    ));
});
