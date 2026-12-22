import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { AgentConfig, type AgentConfigValues } from "../src/config";
import { FreeSpace } from "../src/DiskSpace";
import { type ContainerSpec, DockerClient } from "../src/DockerClient";
import {
  cachedPrefix,
  cachePrefix,
  dropLocalCaches,
  prefixesRoot,
  SameDisk,
  TEMPLATE_MARKER,
  templateDir,
} from "../src/prefixCache";
import { testConfig, unusedDocker } from "./fakes";

const GiB = 1024 ** 3;
let root: string;
let config: AgentConfigValues;
let created: Array<ContainerSpec>;
let labels: Array<Record<string, string>>;
let freeGb: number;
let sameDisk: boolean;
let sessionLive: boolean;

const template = (appId: number, marker: string) => {
  mkdirSync(templateDir(config, appId), { recursive: true });
  writeFileSync(join(templateDir(config, appId), TEMPLATE_MARKER), marker);
};

const entries = () => readdirSync(prefixesRoot(config)).sort();

/** Помощник копии: кладёт каталог под именем из `ENTRY`. */
const docker = {
  ...unusedDocker,
  create: (spec: ContainerSpec) =>
    Effect.sync(() => {
      created.push(spec);
      mkdirSync(join(prefixesRoot(config), spec.env.ENTRY as string, "top"), {
        recursive: true,
      });
    }),
  start: () => Effect.void,
  wait: () => Effect.succeed(0),
  remove: () => Effect.void,
  listByLabel: () => Effect.sync(() => [{ running: sessionLive }]),
  listVolumes: (label: string) =>
    Effect.sync(() =>
      labels
        .filter((entry) => label in entry)
        .map((entry, index) => ({ name: `v${index}`, labels: entry })),
    ),
};

const run = (
  effect: Effect.Effect<unknown, never, AgentConfig | DockerClient>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(AgentConfig, config),
      Effect.provideService(DockerClient, docker as never),
      Effect.provideService(SameDisk, () => sameDisk),
      Effect.provideService(FreeSpace, () => Effect.sync(() => freeGb * GiB)),
    ),
  );

/** Пятиминутная защита только что взятых копий здесь мешала бы. */
const age = (minutes: number, ...names: ReadonlyArray<string>) => {
  const at = new Date(Date.now() - minutes * 60_000);
  for (const name of names)
    utimesSync(join(prefixesRoot(config), name), at, at);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-prefixes-"));
  config = testConfig({
    libraryDir: join(root, "library"),
    scratchDir: join(root, "scratch"),
    minFreeGb: 20,
  });
  mkdirSync(join(config.libraryDir, "steamapps"), { recursive: true });
  mkdirSync(config.scratchDir);
  created = [];
  labels = [];
  freeGb = 100;
  sameDisk = false;
  sessionLive = false;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const entryOf = (appId: number) =>
  entries().find((name) => name.startsWith(`${appId}-`)) as string;

describe("prefix cache", () => {
  it("copies the library template once and binds the copy to its marker", async () => {
    await run(cachePrefix(7, true));
    expect(created).toEqual([]);
    template(7, "proton-1\n");
    expect(cachedPrefix(config, 7)).toBeUndefined();
    await run(cachePrefix(7, true));
    await run(cachePrefix(7, true));

    expect(created).toHaveLength(1);
    expect(created[0]?.user).toBe("1000");
    expect(created[0]?.network).toBe("none");
    expect(created[0]?.binds).toEqual([
      `${templateDir(config, 7)}:/from:ro`,
      `${prefixesRoot(config)}:/to`,
    ]);
    const entry = entryOf(7);
    expect(cachedPrefix(config, 7)).toEqual({
      entry,
      top: join(prefixesRoot(config), entry, "top"),
      mask: join(prefixesRoot(config), entry, "mask"),
    });
    template(7, "proton-2\n");
    expect(cachedPrefix(config, 7)).toBeUndefined();
  });

  it("does nothing when the library is on the same disk", async () => {
    sameDisk = true;
    template(7, "proton-1\n");
    await run(cachePrefix(7, true));
    expect(created).toEqual([]);
  });

  it("in the background waits until there are no sessions", async () => {
    sessionLive = true;
    template(7, "proton-1\n");
    await run(cachePrefix(7, false));
    expect(created).toEqual([]);
    await run(cachePrefix(7, true));
    expect(created).toHaveLength(1);
  });

  it("removes outdated copies, but not those under a session", async () => {
    for (const appId of [7, 8, 9]) {
      template(appId, "proton-1\n");
      await run(cachePrefix(appId, true));
    }
    const [old7, old8, same9] = [entryOf(7), entryOf(8), entryOf(9)];
    age(60, old7, old8, same9);
    labels = [{ "cg.session": "s1", "cg.prefix": old8 }];
    template(7, "proton-2\n");
    template(8, "proton-2\n");
    await run(cachePrefix(7, true));

    expect(entries()).not.toContain(old7);
    expect(entries()).toContain(old8);
    expect(entries()).toContain(same9);
    expect(cachedPrefix(config, 7)).toBeDefined();
  });

  it("without space evicts the least recently used copies, then gives up", async () => {
    for (const appId of [7, 8]) {
      template(appId, "proton-1\n");
      await run(cachePrefix(appId, true));
    }
    age(60, entryOf(8));
    age(30, entryOf(7));
    template(9, "proton-1\n");
    freeGb = 20.5;
    await run(cachePrefix(9, false));
    expect(entries()).toHaveLength(2);
    await run(cachePrefix(9, true));
    expect(entries()).toEqual([]);
    expect(created).toHaveLength(2);
  });

  it("dropLocalCaches keeps what sessions use and what was just taken", async () => {
    for (const appId of [7, 8, 9]) {
      template(appId, "proton-1\n");
      await run(cachePrefix(appId, true));
    }
    const [used, idle, fresh] = [entryOf(7), entryOf(8), entryOf(9)];
    age(60, used, idle);
    labels = [{ "cg.prefix": used, "cg.tools": "b" }];
    const tools = join(config.scratchDir, ".tools");
    for (const slot of ["a", "b"])
      for (const dir of ["Steam/steamapps", "mask"])
        mkdirSync(join(tools, slot, dir), { recursive: true });
    writeFileSync(join(tools, "active"), "b");
    await run(dropLocalCaches);

    expect(entries()).toEqual([used, fresh].sort());
    expect(existsSync(join(tools, "a"))).toBe(false);
    expect(existsSync(join(tools, "b"))).toBe(true);
  });
});
