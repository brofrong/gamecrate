import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Db, gameRequirements, games, ownGames } from "@cg/db";
import { DbTest, seedOwnGame } from "@cg/db/test";
import { Effect, Layer } from "effect";
import {
  importLegacyOwnGames,
  loadOwnGameManifests,
} from "../../src/ownGames/legacyImport";
import {
  type PackageObject,
  PackageStore,
} from "../../src/ownGames/PackageStore";

const repoGames = fileURLToPath(new URL("../../../../games", import.meta.url));
const SOH = 1900000001;

const run = <A, E>(
  effect: Effect.Effect<A, E, Db | PackageStore>,
  store: Layer.Layer<PackageStore> = PackageStore.test(new Map()),
) => Effect.runPromise(effect.pipe(Effect.provide(Layer.merge(DbTest, store))));

const readSoh = Effect.gen(function* () {
  const db = yield* Db;
  const [row] = yield* db.select().from(ownGames);
  const [game] = yield* db.select().from(games);
  const [requirements] = yield* db.select().from(gameRequirements);
  return { row, game, requirements };
});

const tempGames = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "cg-legacy-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
};

const manifestText = (appId: number, slug: string) =>
  JSON.stringify({
    appId,
    slug,
    name: slug,
    version: "1",
    binary: "game",
    upstream: { repo: "https://example.com", ref: "1" },
    inputs: [],
    site: {
      description: "",
      controls: [],
      source: { label: "x", url: "https://example.com" },
      screenshots: [],
    },
    requirements: { minVramBytes: 0, minRamBytes: 0, minCpuThreads: 0 },
  });

describe("importLegacyOwnGames", () => {
  it("imports SoH from the repo: card, requirements and 6 images in S3", async () => {
    const objects = new Map<string, PackageObject>();
    const result = await run(
      Effect.gen(function* () {
        yield* importLegacyOwnGames(repoGames);
        const first = yield* readSoh;
        const keys = [...objects.keys()].toSorted();
        yield* importLegacyOwnGames(repoGames);
        const second = yield* readSoh;
        return { first, second, keys, afterSecond: objects.size };
      }),
      PackageStore.test(objects),
    );
    const { row, game, requirements } = result.first;
    expect(row).toMatchObject({
      appId: SOH,
      slug: "soh",
      version: "9.3.1-1",
      published: false,
      source: {
        label: "Ship of Harkinian (HarbourMasters)",
        url: "https://www.shipofharkinian.com",
      },
      deletingAt: null,
    });
    expect(row?.description).toStartWith("Ocarina of Time");
    expect(row?.controls).toHaveLength(10);
    const files = [
      row?.cover,
      row?.header,
      row?.hero,
      ...(row?.screenshots ?? []),
    ];
    expect(files).toHaveLength(6);
    for (const file of files) expect(file).toMatch(/^[0-9a-f]{16}\.jpg$/);
    expect(result.keys).toEqual(
      files.map((file) => `images/${SOH}/${file}`).toSorted(),
    );
    expect(objects.get(`images/${SOH}/${row?.cover}`)?.type).toBe("image/jpeg");
    expect(game?.name).toBe("The Legend of Zelda: Ocarina of Time");
    expect(requirements).toMatchObject({
      appId: SOH,
      minVramBytes: 1073741824,
      minRamBytes: 2147483648,
      minCpuThreads: 2,
    });
    expect(result.second).toEqual(result.first);
    expect(result.afterSecond).toBe(6);
  });

  it("fills the card of an existing published row without touching published and version", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedOwnGame({
          appId: SOH,
          slug: "soh",
          name: "Ship of Harkinian",
          version: "9.3.1-1",
          published: true,
        });
        yield* importLegacyOwnGames(repoGames);
        return yield* readSoh;
      }),
    );
    expect(result.row).toMatchObject({
      published: true,
      version: "9.3.1-1",
    });
    expect(result.row?.cover).toMatch(/^[0-9a-f]{16}\.jpg$/);
    expect(result.game?.name).toBe("The Legend of Zelda: Ocarina of Time");
  });

  it("leaves a game that already has a cover alone", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* seedOwnGame({
          appId: SOH,
          slug: "soh",
          name: "Своё имя",
          version: "2",
          published: false,
          card: { description: "своё", cover: "aaaaaaaaaaaaaaaa.jpg" },
        });
        yield* importLegacyOwnGames(repoGames);
        return yield* readSoh;
      }),
    );
    expect(result.row).toMatchObject({
      description: "своё",
      cover: "aaaaaaaaaaaaaaaa.jpg",
      version: "2",
      published: false,
    });
    expect(result.game?.name).toBe("Своё имя");
  });

  it("without a configured store skips the import", async () => {
    const result = await run(
      Effect.gen(function* () {
        yield* importLegacyOwnGames(repoGames);
        const db = yield* Db;
        return yield* db.select().from(ownGames);
      }),
      PackageStore.none,
    );
    expect(result).toEqual([]);
  });
});

describe("loadOwnGameManifests", () => {
  it("decodes the real SoH manifest", () => {
    const [soh, ...rest] = loadOwnGameManifests(repoGames);
    expect(rest).toEqual([]);
    expect(soh).toMatchObject({ appId: SOH, slug: "soh", version: "9.3.1-1" });
  });

  it("rejects a slug that differs from the directory, duplicate appId and broken JSON", () => {
    const cases = [
      { "a/game.json": manifestText(1900000005, "b") },
      {
        "a/game.json": manifestText(1900000005, "a"),
        "b/game.json": manifestText(1900000005, "b"),
      },
      { "a/game.json": "{" },
    ];
    const messages = cases.map((files) => {
      const dir = tempGames(files);
      try {
        loadOwnGameManifests(dir);
        return "loaded";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
    expect(messages[0]).toContain('slug "b" не совпадает');
    expect(messages[1]).toContain("appId 1900000005 уже занят");
    expect(messages[2]).toContain("a/game.json");
  });
});
