import { describe, expect, it } from "bun:test";
import { Schema } from "effect";
import { AdminOwnGameDetail, ownGamesRpcs } from "../../src/admin/ownGames";
import { OWN_UPLOAD_PART_BYTES } from "../../src/ownGames";

describe("admin.ownGames", () => {
  it("get отдаёт карточку с версиями и копиями или notFound", () => {
    const detail = {
      appId: 1900000000,
      slug: "sborka-kuba",
      name: "Сборка куба",
      version: null,
      published: false,
      description: "",
      controls: [],
      source: null,
      images: { cover: null, header: null, hero: null, screenshots: [] },
      requirements: { minVramBytes: 0, minRamBytes: 0, minCpuThreads: 0 },
      versions: [
        {
          id: "v1",
          version: "1",
          state: "uploading",
          sizeBytes: 3 * OWN_UPLOAD_PART_BYTES,
          fileName: "game.tar.zst",
          uploadedParts: 2,
          uploadedAt: null,
          createdAt: "2026-12-14T10:00:00.000Z",
          error: null,
        },
      ],
      copies: [
        {
          id: "c1",
          version: "1",
          place: "shared",
          placeName: "Общая библиотека",
          state: "failed",
          error: "Мало места",
        },
      ],
    } as const;
    expect(Schema.decodeUnknownSync(AdminOwnGameDetail)(detail)).toEqual(
      detail,
    );
    expect(
      Schema.decodeUnknownSync(ownGamesRpcs.get.successSchema)("notFound"),
    ).toBe("notFound");
    expect(() =>
      Schema.decodeUnknownSync(AdminOwnGameDetail)({
        ...detail,
        versions: [{ ...detail.versions[0], state: "done" }],
      }),
    ).toThrow();
  });

  it("create: slug проверяется, ответ — appId или slugTaken", () => {
    const payload = Schema.decodeUnknownSync(ownGamesRpcs.create.payloadSchema);
    expect(() => payload({ name: "Игра", slug: "igra" })).not.toThrow();
    expect(() => payload({ name: "Игра", slug: "Igra Game" })).toThrow();
    const success = Schema.decodeUnknownSync(ownGamesRpcs.create.successSchema);
    expect(success({ appId: 1900000000 })).toEqual({ appId: 1900000000 });
    expect(success("slugTaken")).toBe("slugTaken");
  });

  it("startUpload проверяет команду и отдаёт размер части", () => {
    const payload = Schema.decodeUnknownSync(
      ownGamesRpcs.startUpload.payloadSchema,
    );
    const base = {
      appId: 1900000000,
      fileName: "game.zip",
      sizeBytes: 10,
      command: "bin/game",
    };
    expect(() => payload(base)).not.toThrow();
    expect(() => payload({ ...base, command: "/bin/sh" })).toThrow();
    const success = Schema.decodeUnknownSync(
      ownGamesRpcs.startUpload.successSchema,
    );
    expect(
      success({ versionId: "v1", partBytes: OWN_UPLOAD_PART_BYTES }),
    ).toEqual({ versionId: "v1", partBytes: OWN_UPLOAD_PART_BYTES });
    for (const literal of ["notFound", "tooLarge", "badFormat"] as const)
      expect(success(literal)).toBe(literal);
  });

  it("uploadStatus отдаёт номера загруженных частей", () => {
    const status = {
      parts: [1, 2],
      partBytes: OWN_UPLOAD_PART_BYTES,
      sizeBytes: 3 * OWN_UPLOAD_PART_BYTES,
      fileName: "game.zip",
    };
    expect(
      Schema.decodeUnknownSync(ownGamesRpcs.uploadStatus.successSchema)(status),
    ).toEqual(status);
    expect(
      Schema.decodeUnknownSync(ownGamesRpcs.completeUpload.successSchema)(
        "missingParts",
      ),
    ).toBe("missingParts");
  });
});
