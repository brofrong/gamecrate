import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Fiber, Option, References } from "effect";
import { TestClock } from "effect/testing";
import { AgentConfig } from "../src/config";
import { FreeSpace } from "../src/DiskSpace";
import {
  type ContainerInfo,
  type ContainerSpec,
  DockerClient,
  type DockerClientShape,
} from "../src/DockerClient";
import { sessionLayers } from "../src/Overlay";
import { sessionProtonTool } from "../src/PrefixTemplate";
import {
  ANONYMOUS_TOOLS,
  LIBRARY_TOOL,
  COPY_TOOLS,
  newestCopy,
  readTool,
  REDIST_TOOL,
  REFRESH_SCRIPT,
  refreshTools,
  slotToolIds,
  templatedApps,
  TOOLS_RESERVE_GB,
  TOOLS_UPDATE_RESERVE_GB,
} from "../src/SteamTools";
import { activeTools, slotLayers, type ToolsSlot } from "../src/toolsSlots";
import { testConfig, unusedDocker } from "./fakes";

const GiB = 1024 ** 3;
const dirOf = (appId: number) =>
  ({
    1391110: "SteamLinuxRuntime_soldier",
    1070560: "SteamLinuxRuntime",
    1628350: "SteamLinuxRuntime_sniper",
    1493710: "Proton - Experimental",
    228980: "Steamworks Shared",
  })[appId] ?? "SteamLinuxRuntime_4";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-tools-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const config = () =>
  testConfig({
    libraryDir: join(root, "library"),
    scratchDir: join(root, "scratch"),
    installScratchDir: Option.some(join(root, "install-scratch")),
  });
const library = () => join(root, "library", "steamapps");
/** Рантайм, оставленный установкой игры. */
const kept = () => join(root, "install-scratch", ".kept-tools");
const slot = (name: ToolsSlot) => slotLayers(config(), name);

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const manifest = (
  appId: number,
  build: string,
  flags = "4",
  depots: ReadonlyArray<string> = [],
) =>
  `"AppState"\n{\n\t"appid"\t\t"${appId}"\n\t"StateFlags"\t\t"${flags}"\n\t"installdir"\t\t"${dirOf(appId)}"\n\t"buildid"\t\t"${build}"\n\t"InstalledDepots"\n\t{\n${depots.map((id) => `"${id}" { "manifest" "1" "size" "10" }\n`).join("")}\t}\n\t"InstallScripts"\n\t{\n${depots.map((id) => `"${id}" "${id}.vdf"\n`).join("")}\t}\n}\n`;

const putTool = (
  steamapps: string,
  appId: number,
  build: string,
  depots?: ReadonlyArray<string>,
) => {
  write(
    join(steamapps, `appmanifest_${appId}.acf`),
    manifest(appId, build, "4", depots),
  );
  write(join(steamapps, "common", dirOf(appId), "build"), build);
  for (const depot of depots ?? [])
    write(join(steamapps, "common", dirOf(appId), depot), build);
  if (appId === 1493710) {
    write(join(steamapps, "common", dirOf(appId), "version"), `${build}\n`);
    write(join(steamapps, "common", dirOf(appId), "proton"), "#!\n");
    write(
      join(steamapps, "common", dirOf(appId), "toolmanifest.vdf"),
      '"manifest"\n{\n  "require_tool_appid" "4183110"\n}\n',
    );
  }
  if (appId === LIBRARY_TOOL)
    write(join(steamapps, "common", dirOf(appId), "_v2-entry-point"), "#!\n");
};

const container = (name: string): ContainerInfo =>
  ({ name, running: true, labels: {} }) as unknown as ContainerInfo;

/** Та часть сценария помощника, что копирует инструменты: пути контейнера — на диск теста. */
const copyInHelper = (spec: ContainerSpec) => {
  const mounts = spec.binds.map((bind) => bind.split(":") as [string, string]);
  const from = (path: string) => {
    const mount = mounts.find(([, target]) => `/${path}`.startsWith(target));
    return `${mount?.[0]}${`/${path}`.slice(mount?.[1].length)}`;
  };
  const copy = (spec.env.COPY ?? "")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, dir, ...rest] = line.split("/");
      return `${id}/${dir}${from(rest.join("/"))}`;
    })
    .join("\n");
  const apps = slot(spec.env.SLOT as ToolsSlot).steamapps;
  mkdirSync(join(apps, "common"), { recursive: true });
  const done = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", COPY_TOOLS], {
    env: { PATH: process.env.PATH ?? "", COPY: copy, apps },
  });
  expect(done.stderr.toString()).toBe("");
};

/** Помощник «ставит» сборки `remote` в слот из своего окружения. */
const makeFake = () => {
  const state = {
    created: [] as Array<ContainerSpec>,
    removed: [] as Array<string>,
    remote: "200",
    install: true,
    hang: false,
    exit: 0,
    sessions: [] as Array<ContainerInfo>,
    installs: [] as Array<ContainerInfo>,
    volumes: [] as Array<{ name: string; labels: Record<string, string> }>,
    freeGb: 1000,
  };
  const docker: DockerClientShape = {
    ...unusedDocker,
    listByLabel: (label) =>
      Effect.sync(() =>
        label === "cg.session" ? state.sessions : state.installs,
      ),
    listVolumes: () => Effect.sync(() => state.volumes),
    create: (spec) =>
      Effect.sync(() => {
        state.created.push(spec);
        return spec.name;
      }),
    start: () => Effect.void,
    logs: () => Effect.succeed(""),
    remove: (name) => Effect.sync(() => void state.removed.push(name)),
    wait: () =>
      Effect.suspend(() => {
        if (state.hang) return Effect.never;
        const env = state.created.at(-1)?.env as Record<string, string>;
        const target = slot(env.SLOT as ToolsSlot);
        if (state.install)
          for (const appId of ANONYMOUS_TOOLS)
            putTool(target.steamapps, appId, state.remote);
        copyInHelper(state.created.at(-1) as ContainerSpec);
        mkdirSync(join(target.mask, "common"), { recursive: true });
        return Effect.succeed(state.exit);
      }),
  };
  return { state, docker };
};
type Fake = ReturnType<typeof makeFake>;

const provide =
  (fake: Fake) =>
  <A, E>(effect: Effect.Effect<A, E, AgentConfig | DockerClient>) =>
    effect.pipe(
      Effect.provideService(AgentConfig, config()),
      Effect.provideService(DockerClient, fake.docker),
      Effect.provideService(FreeSpace, () =>
        Effect.sync(() => fake.state.freeGb * GiB),
      ),
      Effect.provideService(References.MinimumLogLevel, "None"),
    );

const refresh = (fake: Fake) =>
  Effect.runPromise(refreshTools.pipe(provide(fake)));

describe("refreshTools", () => {
  it("fills the free slot, then switches the active one only for new builds", async () => {
    const fake = makeFake();
    putTool(library(), LIBRARY_TOOL, "50");
    expect(activeTools(config())).toBeUndefined();

    expect(await refresh(fake)).toBe("updated");
    expect(activeTools(config())).toEqual(slot("a"));
    expect(readTool(slot("a").steamapps, 1493710)?.buildId).toBe("200");
    expect(readTool(slot("a").steamapps, LIBRARY_TOOL)?.buildId).toBe("50");

    // Второй слот догоняет первый, но менять активный незачем.
    expect(await refresh(fake)).toBe("current");
    expect(activeTools(config())?.slot).toBe("a");
    expect(fake.state.created.map((spec) => spec.env.COPY)).toEqual([
      "4183110/SteamLinuxRuntime_4/library",
      "4183110/SteamLinuxRuntime_4/tools/a/Steam/steamapps",
    ]);

    fake.state.remote = "201";
    expect(await refresh(fake)).toBe("updated");
    expect(activeTools(config())?.slot).toBe("b");
    expect(readTool(slot("a").steamapps, 1493710)?.buildId).toBe("200");
    // Рантайм Proton в слоте уже той же сборки: копировать нечего.
    expect(fake.state.created.at(-1)?.env.COPY).toBe("");
    expect(new Set(fake.state.removed)).toEqual(new Set(["cg-steam-tools"]));
  });

  it("helper has the network but no secrets, and sees the runtime read-only", async () => {
    const fake = makeFake();
    putTool(library(), LIBRARY_TOOL, "50");
    await refresh(fake);
    const spec = fake.state.created[0] as ContainerSpec;
    expect(spec.network).toBe("cg-sessions");
    expect(spec.user).toBe("1000");
    expect(spec.binds).toEqual([
      `${join(root, "scratch", ".tools")}:/tools`,
      `${library()}:/library:ro`,
    ]);
    expect(Object.keys(spec.env).sort()).toEqual([
      "COPY",
      "SLOT",
      "STEAMCMD_URL",
      "TOOLS",
    ]);
  });

  it("keeps every runtime of native games off the slow library disk", async () => {
    await refresh(makeFake());
    const tools = slotToolIds(activeTools(config()));
    // scout, soldier, sniper
    for (const appId of [1070560, 1391110, 1628350])
      expect(tools).toContain(appId);
  });

  it("takes the runtime an install left behind when it is newer", async () => {
    const fake = makeFake();
    putTool(library(), LIBRARY_TOOL, "50");
    await refresh(fake);
    // Число, а не строка: "100" новее "50".
    putTool(kept(), LIBRARY_TOOL, "100");
    expect(await refresh(fake)).toBe("updated");
    expect(fake.state.created.at(-1)?.binds).toContain(`${kept()}:/kept:ro`);
    expect(slotToolIds(activeTools(config()))).toEqual(
      new Set([...ANONYMOUS_TOOLS, LIBRARY_TOOL]),
    );
    expect(readTool(slot("b").steamapps, LIBRARY_TOOL)?.buildId).toBe("100");
    putTool(library(), LIBRARY_TOOL, "101");
    expect(newestCopy(config(), LIBRARY_TOOL)?.steamapps).toBe(library());
  });

  it("adds the depots of the next install to the redistributables", async () => {
    const fake = makeFake();
    putTool(library(), LIBRARY_TOOL, "50");
    putTool(library(), REDIST_TOOL, "9", ["228985"]);
    expect(await refresh(fake)).toBe("updated");
    expect(slotToolIds(activeTools(config())).has(REDIST_TOOL)).toBe(true);
    // Та же сборка, но следующей игре понадобилось ещё одно депо.
    putTool(kept(), REDIST_TOOL, "9", ["228985", "228989"]);
    expect(await refresh(fake)).toBe("updated");
    expect(fake.state.created.at(-1)?.env.COPY).toBe(
      [
        "4183110/SteamLinuxRuntime_4/tools/a/Steam/steamapps",
        "228980/Steamworks Shared/kept",
      ].join("\n"),
    );
    expect(readTool(slot("b").steamapps, REDIST_TOOL)?.depots).toEqual([
      "228985",
      "228989",
    ]);
  });

  // Teardown и Satisfactory не запускались: в копии с большим числом депо не было Visual C++ 2022.
  it("a copy with more depots does not hide a depot only the other copy has", async () => {
    const fake = makeFake();
    putTool(library(), REDIST_TOOL, "9", ["228989", "228990"]);
    putTool(kept(), REDIST_TOOL, "9", ["228985", "228988", "228990"]);
    expect(await refresh(fake)).toBe("updated");
    const steamapps = slot("a").steamapps;
    expect(readTool(steamapps, REDIST_TOOL)?.depots).toEqual([
      "228985",
      "228988",
      "228989",
      "228990",
    ]);
    const files = join(steamapps, "common", dirOf(REDIST_TOOL));
    for (const depot of ["228985", "228988", "228989", "228990"])
      expect(readFileSync(join(files, depot), "utf8")).toBe("9");
    // Steam находит сценарии установки по манифесту.
    expect(
      readFileSync(join(steamapps, `appmanifest_${REDIST_TOOL}.acf`), "utf8"),
    ).toMatch(/"228989"\s+"228989\.vdf"/);
    // Объединённая копия — уже то, что нужно: второй слот берёт её с активного, целиком.
    expect(await refresh(fake)).toBe("current");
    expect(fake.state.created.at(-1)?.env.COPY).toBe(
      "228980/Steamworks Shared/tools/a/Steam/steamapps",
    );
  });

  it("a newer build of the redistributables keeps the depots it did not bring", async () => {
    putTool(library(), REDIST_TOOL, "9", ["228985", "228989"]);
    putTool(kept(), REDIST_TOOL, "10", ["228985"]);
    await refresh(makeFake());
    const { steamapps } = slot("a");
    expect(readTool(steamapps, REDIST_TOOL)).toMatchObject({
      buildId: "10",
      depots: ["228985", "228989"],
    });
    const files = join(steamapps, "common", dirOf(REDIST_TOOL));
    expect(readFileSync(join(files, "228985"), "utf8")).toBe("10");
    expect(readFileSync(join(files, "228989"), "utf8")).toBe("9");
  });

  it("does not start next to a session, an install or on a mounted slot", async () => {
    for (const set of [
      (fake: Fake) => fake.state.sessions.push(container("cg-session-s1")),
      (fake: Fake) => fake.state.installs.push(container("cg-install-j1")),
      (fake: Fake) =>
        fake.state.volumes.push({
          name: "cg-s-old-apps",
          labels: { "cg.tools": "a" },
        }),
    ]) {
      const fake = makeFake();
      set(fake);
      expect(await refresh(fake)).toBe("busy");
      expect(fake.state.created).toEqual([]);
    }
  });

  it("a session that appears stops the download and keeps the active slot", async () => {
    const fake = makeFake();
    fake.state.hang = true;
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(refreshTools);
        yield* TestClock.adjust("20 seconds");
        expect(fake.state.created).toHaveLength(1);
        fake.state.sessions.push(container("cg-session-s1"));
        yield* TestClock.adjust("5 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(provide(fake), Effect.provide(TestClock.layer())),
    );
    expect(outcome).toBe("busy");
    expect(fake.state.removed.at(-1)).toBe("cg-steam-tools");
    expect(activeTools(config())).toBeUndefined();
  });

  it("no space: nothing is downloaded", async () => {
    const fake = makeFake();
    fake.state.freeGb = config().minFreeGb + TOOLS_RESERVE_GB - 1;
    expect(await refresh(fake)).toBe("no-space");
    expect(fake.state.created).toEqual([]);
  });

  it("updating a filled slot needs less space than the first download", async () => {
    const fake = makeFake();
    await refresh(fake);
    await refresh(fake);
    fake.state.remote = "201";
    fake.state.freeGb = config().minFreeGb + TOOLS_UPDATE_RESERVE_GB - 1;
    expect(await refresh(fake)).toBe("no-space");
    fake.state.freeGb = config().minFreeGb + TOOLS_UPDATE_RESERVE_GB;
    expect(await refresh(fake)).toBe("updated");
  });

  it("an incomplete slot or a failed helper never becomes active", async () => {
    const fake = makeFake();
    fake.state.install = false;
    expect(await refresh(fake)).toBe("failed");
    fake.state.install = true;
    fake.state.exit = 1;
    expect(await refresh(fake)).toBe("failed");
    expect(activeTools(config())).toBeUndefined();
  });
});

describe("readTool", () => {
  it("ignores a tool that is still being installed or has no directory", () => {
    const steamapps = library();
    putTool(steamapps, 1391110, "7");
    expect(readTool(steamapps, 1391110)).toEqual({
      buildId: "7",
      depots: [],
      dirName: "SteamLinuxRuntime_soldier",
    });
    write(
      join(steamapps, "appmanifest_1391110.acf"),
      manifest(1391110, "8", "1026"),
    );
    expect(readTool(steamapps, 1391110)).toBeUndefined();
    putTool(steamapps, 1070560, "7");
    rmSync(join(steamapps, "common", "SteamLinuxRuntime"), {
      recursive: true,
    });
    expect(readTool(steamapps, 1070560)).toBeUndefined();
  });

  it("templatedApps lists only games", () => {
    expect(templatedApps(config())).toEqual([]);
    for (const name of [
      "1966900",
      "0",
      "abc",
      "1794680.new",
      "1493710",
      "228980",
    ])
      mkdirSync(join(library(), "compatdata", name), { recursive: true });
    expect(templatedApps(config())).toEqual([1966900]);
  });
});

describe("slotToolIds", () => {
  it("counts only delivered tools", () => {
    expect(slotToolIds(undefined)).toEqual(new Set());
    putTool(slot("a").steamapps, 1391110, "7");
    write(
      join(slot("a").steamapps, "appmanifest_1070560.acf"),
      manifest(1070560, "8", "1026"),
    );
    expect(slotToolIds(slot("a"))).toEqual(new Set([1391110]));
  });
});

describe("tools in the session layers", () => {
  const shared = {
    version: "games/1/2/steamapps",
    prefix: { path: "games/1/2/prefix", protonBuild: "200" },
    runtimes: ["runtimes/3/4/steamapps"],
  };

  it("lie above the library and its shared runtimes, but under the game", () => {
    const tools = slot("b");
    const plain = sessionLayers(config(), "s1", undefined, undefined, tools);
    expect(plain.apps.lower).toEqual([tools.steamapps, tools.mask, library()]);
    expect(plain.labels).toEqual({ "cg.session": "s1", "cg.tools": "b" });

    const store = join(root, "shared");
    mkdirSync(store);
    const withStore = {
      ...config(),
      sharedLibraryDir: { _tag: "Some", value: store } as never,
    };
    expect(
      sessionLayers(withStore, "s1", shared, "200", tools).apps.lower,
    ).toEqual([
      join(store, shared.version),
      join(store, shared.prefix.path),
      tools.steamapps,
      tools.mask,
      join(store, "runtimes/3/4/steamapps"),
      library(),
    ]);
  });

  it("the session's Proton is the one from the slot", () => {
    putTool(library(), 1493710, "100");
    putTool(library(), LIBRARY_TOOL, "50");
    expect(sessionProtonTool(config(), undefined)?.build).toBe("100");
    putTool(slot("a").steamapps, 1493710, "200");
    // Рантайма в слоте нет: берётся из библиотеки под ним.
    expect(sessionProtonTool(config(), slot("a"))).toEqual({
      dirName: "Proton - Experimental",
      build: "200",
      runtimeDirName: "SteamLinuxRuntime_4",
    });
  });
});

describe("activeTools", () => {
  it("a missing, broken or half-built slot means the library", () => {
    const active = join(root, "scratch", ".tools", "active");
    write(active, "../a");
    expect(activeTools(config())).toBeUndefined();
    write(active, "a\n");
    expect(activeTools(config())).toBeUndefined();
    mkdirSync(slot("a").steamapps, { recursive: true });
    expect(activeTools(config())).toBeUndefined();
    mkdirSync(slot("a").mask, { recursive: true });
    expect(activeTools(config())).toEqual(slot("a"));
  });
});

describe("refresh script", () => {
  it("cleans steamcmd's leftovers and masks every tool of the slot", async () => {
    const tools = join(root, "scratch", ".tools");
    putTool(library(), LIBRARY_TOOL, "50");
    putTool(library(), REDIST_TOOL, "9");
    // Прежняя сборка рантайма: её лишние файлы не должны пережить копирование.
    write(join(slot("a").steamapps, "common/SteamLinuxRuntime_4/old"), "x");
    write(join(slot("a").mask, "common/Gone"), "");
    const steamcmd = join(tools, "cmd", "steamcmd.sh");
    write(
      steamcmd,
      `#!/bin/bash
echo "$@" > ${root}/args
mkdir -p "$HOME/Steam/steamapps/common/Proton - Experimental" "$HOME/Steam/steamapps/downloading/1"
touch "$HOME/Steam/steamapps/libraryfolders.vdf" "$HOME/Steam/steamapps/appmanifest_1493710.acf"
exit 7
`,
    );
    chmodSync(steamcmd, 0o755);
    const bin = join(root, "bin");
    write(join(bin, "mknod"), `#!/bin/sh\necho "$2 $3 $4" > "$1"\n`);
    chmodSync(join(bin, "mknod"), 0o755);
    const child = Bun.spawn(
      ["bash", "-c", REFRESH_SCRIPT.replaceAll("/tools", tools)],
      {
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          SLOT: "a",
          TOOLS: "1391110 1493710",
          STEAMCMD_URL: "http://127.0.0.1:1/",
          COPY: [
            `4183110/SteamLinuxRuntime_4${library()}`,
            `228980/Steamworks Shared${library()}`,
          ].join("\n"),
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const stderr = await new Response(child.stderr).text();
    expect({ exit: await child.exited, stderr }).toEqual({
      exit: 0,
      stderr: "",
    });
    expect(readFileSync(join(root, "args"), "utf8").trim()).toBe(
      "+login anonymous +app_update 1391110 +app_update 1493710 +quit",
    );
    expect(readdirSync(slot("a").steamapps).sort()).toEqual([
      "appmanifest_1493710.acf",
      "appmanifest_228980.acf",
      "appmanifest_4183110.acf",
      "common",
    ]);
    expect(
      existsSync(join(slot("a").steamapps, "common/SteamLinuxRuntime_4/old")),
    ).toBe(false);
    expect(readdirSync(join(slot("a").mask, "common")).sort()).toEqual([
      "Proton - Experimental",
      "SteamLinuxRuntime_4",
      "Steamworks Shared",
    ]);
    expect(
      readFileSync(join(slot("a").mask, "common/SteamLinuxRuntime_4"), "utf8"),
    ).toBe("c 0 0\n");
  });
});
