// Сессия Steam берёт Proton и рантаймы из слота на SCRATCH_DIR, а файлы игры прогреваются.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect, Option } from "effect";
import { TEMPLATE_MARKER } from "../../src/prefixCache";
import { type Fake, run, sessionSpecs, start } from "./harness";

let dir: string;
let library: string;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-local-tools-"));
  library = join(dir, "library", "steamapps");
  write(
    join(library, `appmanifest_${start.appId}.acf`),
    `"AppState"\n{\n\t"appid"\t\t"${start.appId}"\n\t"installdir"\t\t"Game"\n}\n`,
  );
  write(join(library, "common/Game/data"), "x".repeat(2 * 1024 * 1024));
  mkdirSync(join(dir, "games/soh/1/files"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const withSlot = (fake: Fake) => {
  const tools = join(fake.state.scratch, ".tools");
  mkdirSync(join(tools, "b/Steam/steamapps"), { recursive: true });
  mkdirSync(join(tools, "b/mask"));
  writeFileSync(join(tools, "active"), "b");
};

const apps = (fake: Fake) =>
  fake.state.createdVolumes.find((volume) => volume.name === "cg-s-s1-apps");

const config = () => ({
  libraryDir: join(dir, "library"),
  gamesDir: Option.some(join(dir, "games")),
});

describe("local Steam tools", () => {
  it("a Steam session mounts the active slot and warms the game up", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          const tools = join(h.fake.state.scratch, ".tools", "b");
          expect(apps(h.fake)?.overlay.lower).toEqual([
            join(tools, "Steam/steamapps"),
            join(tools, "mask"),
            library,
          ]);
          expect(apps(h.fake)?.labels).toEqual({
            "cg.session": "s1",
            "cg.tools": "b",
          });
          yield* Effect.promise(() => Bun.sleep(200));
          yield* h.tick("0 seconds");
          expect(h.fake.state.logged.join("\n")).toContain(
            "Game files prewarmed",
          );
        }),
      withSlot,
      { config: config(), minLogLevel: "All" },
    ));

  it("a session takes the local copy of the prefix over the library", () => {
    const template = join(library, "compatdata", String(start.appId));
    write(join(template, TEMPLATE_MARKER), "proton-1\n");
    return run(
      (h) =>
        Effect.gen(function* () {
          const entry = `${start.appId}-${createHash("sha256").update("proton-1\n").digest("hex").slice(0, 12)}`;
          const copy = join(h.fake.state.scratch, ".prefixes", entry);
          mkdirSync(copy, { recursive: true });
          yield* h.supervisor.handle(start);
          yield* h.tick("0 seconds");
          expect(apps(h.fake)?.overlay.lower).toEqual([
            join(copy, "top"),
            join(copy, "mask"),
            library,
          ]);
          expect(apps(h.fake)?.labels).toEqual({
            "cg.session": "s1",
            "cg.prefix": entry,
          });
        }),
      () => {},
      { config: config() },
    );
  });

  it("an own game does not need Steam tools", () => {
    write(join(dir, "games/soh/1/run"), "#!/bin/sh\n");
    return run(
      (h) =>
        Effect.gen(function* () {
          yield* h.supervisor.handle({
            ...start,
            ownGame: { slug: "soh", version: "1" },
          });
          yield* h.tick("0 seconds");
          expect(sessionSpecs(h.fake)).toHaveLength(1);
          expect(apps(h.fake)?.overlay.lower).toEqual([library]);
          expect(apps(h.fake)?.labels).toEqual({ "cg.session": "s1" });
        }),
      withSlot,
      { config: config() },
    );
  });
});
