import { describe, expect, it } from "bun:test";
import { Effect, References } from "effect";
import { DockerClient, DockerError } from "../../src/DockerClient";
import { HOME_DIR } from "../../src/profile/HomeProfile";
import {
  parseCollections,
  parseLastPlayed,
  readSteamLibraries,
} from "../../src/steam/library";
import { LOGIN_FILES } from "../../src/steam/loginSeed";
import { tarOfFile, unusedDocker } from "../fakes";

const collection = (id: string, value: object) => [
  `user-collections.${id}`,
  {
    key: `user-collections.${id}`,
    timestamp: 1,
    version: "1",
    value: JSON.stringify({ id, ...value }),
  },
];

describe("parseCollections", () => {
  it("keeps the player's own collections only", () => {
    const text = JSON.stringify([
      ["showcase.1", { value: "{}" }],
      collection("favorite", { name: "Favorites", added: [10, 20] }),
      collection("uc-1", {
        name: "  Хорроры 👻 ",
        added: [30, 30, 40, 50],
        removed: [40],
      }),
      collection("uc-empty", { name: "Пусто" }),
      collection("hidden", { name: "Hidden", added: [60] }),
      collection("uc-dynamic", {
        name: "Кооператив",
        added: [],
        filterSpec: { nFormatVersion: 2 },
      }),
      [
        "user-collections.uc-deleted",
        { key: "user-collections.uc-deleted", is_deleted: true },
      ],
    ]);
    expect(parseCollections(text)).toEqual([
      { id: "favorite", name: "Favorites", appIds: [10, 20] },
      { id: "uc-1", name: "Хорроры 👻", appIds: [30, 50] },
      { id: "uc-empty", name: "Пусто", appIds: [] },
    ]);
  });

  it("skips broken entries and values that are not Steam app ids", () => {
    const text = JSON.stringify([
      ["user-collections.a", { value: "{ broken" }],
      ["user-collections.b", null],
      collection("uc-noname", { name: "   ", added: [1] }),
      collection("uc-ok", {
        name: "Ок",
        added: [1, "2", -3, 4.5, 3_000_000_000, null],
      }),
    ]);
    expect(parseCollections(text)).toEqual([
      { id: "uc-ok", name: "Ок", appIds: [1] },
    ]);
  });

  it("limits the number of collections and the name length", () => {
    const text = JSON.stringify(
      Array.from({ length: 250 }, (_, i) =>
        collection(`uc-${i}`, { name: "ы".repeat(500), added: [1] }),
      ),
    );
    const collections = parseCollections(text);
    expect(collections).toHaveLength(200);
    expect(collections?.[0]?.name).toHaveLength(100);
  });

  it("limits app ids over all collections and skips overlong ids", () => {
    const added = Array.from({ length: 15_000 }, (_, i) => i + 1);
    const collections = parseCollections(
      JSON.stringify([
        collection("x".repeat(201), { name: "Длинный", added: [1] }),
        collection("uc-1", { name: "A", added }),
        collection("uc-2", { name: "B", added }),
        collection("uc-3", { name: "C", added }),
      ]),
    );
    expect(collections?.map(({ id, appIds }) => [id, appIds.length])).toEqual([
      ["uc-1", 15_000],
      ["uc-2", 5_000],
      ["uc-3", 0],
    ]);
  });

  it("drops characters Postgres rejects in jsonb", () => {
    const text = JSON.stringify([
      collection("uc-1", { name: "A\0B\ud800", added: [1] }),
    ]);
    expect(parseCollections(text)?.[0]?.name).toBe("AB\ufffd");
  });

  it("treats a file before the first sync as not read", () => {
    expect(parseCollections("[]")).toBeUndefined();
    expect(parseCollections('[["showcase.1",{"value":"{}"}]]')).toEqual([]);
  });

  it("is undefined for a file that is not the expected JSON", () => {
    expect(parseCollections("[[")).toBeUndefined();
    expect(parseCollections('{"a":1}')).toBeUndefined();
  });
});

const localConfig = (apps: string) =>
  `"UserLocalConfigStore" { "Software" { "valve" { "Steam" { "apps" { ${apps} } } } } }`;

describe("parseLastPlayed", () => {
  it("reads dates and drops zero, broken and non-Steam ones", () => {
    expect(
      parseLastPlayed(
        localConfig(
          `"10" { "LastPlayed" "1700000000" }
           "20" { "LastPlayed" "0" }
           "30" { "Playtime" "5" }
           "40" { "LastPlayed" "99999999999" }
           "50" "text"
           "3000000000" { "LastPlayed" "1700000000" }`,
        ),
      ),
    ).toEqual({ "10": 1700000000 });
  });

  it("is empty without apps and undefined for a broken file", () => {
    expect(parseLastPlayed('"UserLocalConfigStore" { }')).toEqual({});
    expect(parseLastPlayed('"UserLocalConfigStore" { "broken')).toBeUndefined();
  });
});

const read = (files: Record<string, string | DockerError>) =>
  readSteamLibraries("c1").pipe(
    Effect.provideService(DockerClient, {
      ...unusedDocker,
      getArchive: (_container: string, path: string) => {
        const file = files[path.slice(HOME_DIR.length + 1)];
        if (file instanceof DockerError) return Effect.fail(file);
        return file === undefined
          ? Effect.fail(
              new DockerError({
                operation: "getArchive",
                status: 404,
                message: "no such file",
              }),
            )
          : Effect.succeed(
              tarOfFile(
                path.slice(path.lastIndexOf("/") + 1),
                new TextEncoder().encode(file),
              ),
            );
      },
    }),
    Effect.provideService(References.MinimumLogLevel, "None"),
    Effect.runPromise,
  );

const USERDATA = ".local/share/Steam/userdata";
const loginUsers = (...steamIds: ReadonlyArray<string>) =>
  `"users" { ${steamIds.map((id) => `"${id}" { "AccountName" "a" }`).join(" ")} }`;

describe("readSteamLibraries", () => {
  it("reads every account and omits a file that is missing", async () => {
    expect(
      await read({
        [LOGIN_FILES.loginUsers]: loginUsers(
          "76561197960265729",
          "76561197960265730",
          "76561197960265731",
        ),
        [`${USERDATA}/1/config/cloudstorage/cloud-storage-namespace-1.json`]:
          JSON.stringify([collection("uc-1", { name: "A", added: [10] })]),
        [`${USERDATA}/1/config/localconfig.vdf`]: localConfig(
          '"10" { "LastPlayed" "1700000000" }',
        ),
        [`${USERDATA}/2/config/localconfig.vdf`]: localConfig(""),
      }),
    ).toEqual([
      {
        steamId: "76561197960265729",
        collections: [{ id: "uc-1", name: "A", appIds: [10] }],
        lastPlayed: { "10": 1700000000 },
      },
      { steamId: "76561197960265730", lastPlayed: {} },
    ]);
  });

  it("keeps the other accounts when one file is unreadable", async () => {
    expect(
      await read({
        [LOGIN_FILES.loginUsers]: loginUsers(
          "76561197960265729",
          "76561197960265730",
        ),
        [`${USERDATA}/1/config/localconfig.vdf`]: localConfig(
          '"10" { "LastPlayed" "1700000000" }',
        ),
        [`${USERDATA}/2/config/localconfig.vdf`]: new DockerError({
          operation: "getArchive",
          status: 500,
          message: "boom",
        }),
      }),
    ).toEqual([
      { steamId: "76561197960265729", lastPlayed: { "10": 1700000000 } },
    ]);
  });

  it("does not fail when Docker does", async () => {
    expect(
      await read({
        [LOGIN_FILES.loginUsers]: new DockerError({
          operation: "getArchive",
          status: 500,
          message: "boom",
        }),
      }),
    ).toEqual([]);
  });
});
