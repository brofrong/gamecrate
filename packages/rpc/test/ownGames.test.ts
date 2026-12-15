import { describe, expect, it } from "bun:test";
import { Schema } from "effect";
import { AgentCommand } from "../src/agent";
import {
  isOwnAppId,
  ownArchiveFormatOf,
  OwnGameCommand,
  OwnGameImages,
  OwnGameInfo,
  OwnGameManifest,
  OwnGamePackage,
  OwnGameSlug,
  ownGameAssetUrl,
  slugFromName,
} from "../src/ownGames";

const baseManifest = {
  appId: 1900000001,
  slug: "soh",
  name: "Ship of Harkinian",
  version: "9.3.1-1",
  binary: "soh.elf",
  upstream: {
    repo: "https://github.com/HarbourMasters/Shipwright",
    ref: "9.3.1",
  },
  inputs: [{ name: "gamepad", label: "Геймпад" }],
  site: {
    description: "Фанатский ПК-порт Ocarina of Time.",
    controls: [{ action: "Прыжок", keyboard: "Пробел", gamepad: "A" }],
    source: {
      label: "Shipwright",
      url: "https://github.com/HarbourMasters/Shipwright",
    },
    screenshots: ["cover.jpg"],
  },
  requirements: { minVramBytes: 0, minRamBytes: 0, minCpuThreads: 0 },
} as const;

describe("ownGames", () => {
  it("isOwnAppId splits at OWN_APP_ID_MIN", () => {
    expect(isOwnAppId(1_899_999_999)).toBe(false);
    expect(isOwnAppId(1_900_000_001)).toBe(true);
  });

  it("package rejects path and bind characters", () => {
    for (const version of ["../x", "a:b", "a,b", "a b", ".hidden"])
      expect(Schema.is(OwnGamePackage)({ slug: "soh", version })).toBe(false);
    expect(Schema.is(OwnGamePackage)({ slug: "soh", version: "9.3.1-1" })).toBe(
      true,
    );
  });

  it("manifest rejects appId below the own range", () => {
    expect(() =>
      Schema.decodeUnknownSync(OwnGameManifest)({
        ...baseManifest,
        appId: 570,
      }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(OwnGameManifest)(baseManifest),
    ).not.toThrow();
  });

  it("StartSession without ownGame decodes as before", () => {
    const start = {
      _tag: "StartSession",
      sessionId: "s1",
      userId: "u1",
      appId: 1900000001,
      slot: 0,
      udpPort: 59000,
      profile: null,
      steamLogin: null,
    } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(start)).toEqual(start);
  });

  it("ownGameAssetUrl", () =>
    expect(ownGameAssetUrl(1900000001, "cover.jpg")).toBe(
      "/own-games/1900000001/cover.jpg",
    ));
});

describe("slugFromName", () => {
  it("transliterates Russian and joins words with a dash", () => {
    expect(slugFromName("Сборка куба 2")).toBe("sborka-kuba-2");
    expect(slugFromName("Ёжик!!")).toBe("yozhik");
    expect(slugFromName("Щука, шхуна и цех")).toBe("shchuka-shkhuna-i-tsekh");
    expect(slugFromName("Объявление: съезд")).toBe("obyavlenie-sezd");
  });

  it("falls back to game when nothing is left", () => {
    expect(slugFromName("!!!")).toBe("game");
    expect(slugFromName("")).toBe("game");
  });

  it("result always passes OwnGameSlug, even when cut to 32", () => {
    const slug = slugFromName(`${"a".repeat(31)} b`);
    expect(slug).toBe("a".repeat(31));
    for (const name of [
      "Ship of Harkinian",
      "  --Hello--World--  ",
      "x".repeat(80),
    ])
      expect(Schema.is(OwnGameSlug)(slugFromName(name))).toBe(true);
  });
});

describe("OwnGameImages", () => {
  it("accepts only hashed jpg names", () => {
    const ok = Schema.is(OwnGameImages);
    const empty = { cover: null, header: null, hero: null, screenshots: [] };
    expect(ok(empty)).toBe(true);
    expect(ok({ ...empty, cover: "0123456789abcdef.jpg" })).toBe(true);
    for (const file of ["cover.jpg", "../x.jpg", "0123456789ABCDEF.jpg"])
      expect(ok({ ...empty, cover: file })).toBe(false);
    expect(ok({ ...empty, screenshots: ["shot-1.jpg"] })).toBe(false);
  });
});

describe("ownArchiveFormatOf", () => {
  it("recognises formats case-insensitively", () => {
    expect(ownArchiveFormatOf("Game.TAR.GZ")).toBe("tar.gz");
    expect(ownArchiveFormatOf("game-1.2.tar.zst")).toBe("tar.zst");
    expect(ownArchiveFormatOf("x.zip")).toBe("zip");
  });

  it("rejects unsupported names", () => {
    for (const name of ["x.tgz", "x.tar", "zip", "x.gz", "x.zip.part", ""])
      expect(ownArchiveFormatOf(name)).toBeUndefined();
  });
});

describe("OwnGameCommand", () => {
  const ok = Schema.is(OwnGameCommand);

  it("accepts empty and relative commands with arguments", () => {
    for (const command of [
      "",
      "Game.x86_64",
      "bin/game --fullscreen",
      "./bin/game --dir=../saves",
    ])
      expect(ok(command)).toBe(true);
  });

  it("rejects absolute, parent and multi-line paths", () => {
    for (const command of [
      "/bin/sh",
      "../x",
      "bin/../../x --y",
      "  /bin/sh -c id",
      "game\nrm -rf /",
      "x".repeat(513),
    ])
      expect(ok(command)).toBe(false);
  });
});

describe("OwnGameInfo", () => {
  it("decodes a card without source", () => {
    const info = {
      description: "",
      controls: [],
      source: null,
      screenshots: [],
      published: false,
    } as const;
    expect(Schema.decodeUnknownSync(OwnGameInfo)(info)).toEqual(info);
  });
});

// `OwnGameManifest` остаётся только для импорта старых `games/<slug>/game.json`.
describe("OwnGameManifest of SoH", () => {
  it("decodes inputs and site", () => {
    const manifest = Schema.decodeUnknownSync(OwnGameManifest)({
      ...baseManifest,
      inputs: [{ name: "rom", label: "ROM Ocarina of Time" }],
      site: {
        ...baseManifest.site,
        screenshots: ["shot-1.jpg", "shot-2.jpg"],
      },
    });
    expect(manifest.inputs.map((i) => i.name)).toEqual(["rom"]);
    expect(manifest.site.screenshots).toEqual(["shot-1.jpg", "shot-2.jpg"]);
  });
});
