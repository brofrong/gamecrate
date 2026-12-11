import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import {
  asGameUser,
  SHARED_MARKER,
  sharedPath,
  sharedStatus,
} from "../src/SharedLibrary";
import { testConfig } from "./fakes";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-shared-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const config = () => testConfig({ sharedLibraryDir: Option.some(root) });

describe("SharedLibrary", () => {
  it("reports nothing without SHARED_LIBRARY_DIR", async () => {
    expect(await Effect.runPromise(sharedStatus(testConfig()))).toBe(undefined);
  });

  it("reports unavailable without marker", async () => {
    expect(SHARED_MARKER).toBe(".cg-library");
    expect(await Effect.runPromise(sharedStatus(config()))).toBe("unavailable");
    // Каталога нет совсем (хранилище не смонтировано и точки нет).
    expect(
      await Effect.runPromise(
        sharedStatus(
          testConfig({ sharedLibraryDir: Option.some(join(root, "missing")) }),
        ),
      ),
    ).toBe("unavailable");
  });

  it("reports ready with marker", async () => {
    writeFileSync(join(root, SHARED_MARKER), "");
    expect(await Effect.runPromise(sharedStatus(config()))).toBe("ready");
  });

  it("sharedPath resolves paths relative to the storage root", () => {
    expect(sharedPath(config(), "games/10/42/steamapps")).toBe(
      join(root, "games/10/42/steamapps"),
    );
    expect(sharedPath(config(), "runtimes/1628350/7/steamapps/")).toBe(
      join(root, "runtimes/1628350/7/steamapps"),
    );
  });

  it("sharedPath rejects traversal", () => {
    for (const relative of [
      "",
      ".",
      "./",
      "..",
      "../etc",
      "games/../..",
      "a/../../b",
      "a/..",
      "/etc",
      "//etc",
      // `:` и `,` разбили бы опцию `lowerdir=` на лишние каталоги.
      "games/1/2:/etc",
      "games/1/2,upperdir=/x",
      "games/1/2\\:x",
      "games/1/2 x",
    ])
      expect(() => sharedPath(config(), relative)).toThrow();
  });

  it("sharedPath without SHARED_LIBRARY_DIR is a defect", () => {
    expect(() => sharedPath(testConfig(), "games/1/2/steamapps")).toThrow();
  });

  it("asGameUser runs argv as uid/gid 1000 without supplementary groups", () => {
    expect(asGameUser(["mkdir", "-p", "/x"])).toEqual([
      "setpriv",
      "--reuid=1000",
      "--regid=1000",
      "--clear-groups",
      "--",
      "mkdir",
      "-p",
      "/x",
    ]);
  });
});
