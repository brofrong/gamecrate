import { describe, expect, it } from "bun:test";
import { Schema } from "effect";
import {
  CloudSettings,
  defaultCloudSettings,
  withCloudSettingsDefaults,
} from "../src/cloud";

describe("CloudSettings.sharedLibrary", () => {
  it("rejects enabled shared library without export", () => {
    const result = Schema.decodeUnknownExit(CloudSettings)({
      ...defaultCloudSettings,
      sharedLibrary: { enabled: true, nfsExport: "", sizeGb: 1000 },
    });
    expect(result._tag).toBe("Failure");
    expect(String(result)).toContain("укажите адрес хранилища");
    expect(String(result)).toContain('["sharedLibrary"]["nfsExport"]');
  });

  it("accepts disabled shared library with empty export", () => {
    const value = {
      ...defaultCloudSettings,
      sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 1000 },
    };
    expect(Schema.decodeUnknownSync(CloudSettings)(value)).toEqual(value);
  });

  it("accepts enabled shared library with an NFS export", () => {
    const value = {
      ...defaultCloudSettings,
      sharedLibrary: {
        enabled: true,
        nfsExport: "10.77.0.5:/shares/share-6c1f2a",
        sizeGb: 1000,
      },
    };
    expect(Schema.decodeUnknownSync(CloudSettings)(value)).toEqual(value);
  });

  it("withCloudSettingsDefaults fills sharedLibrary for an old row", () => {
    const { sharedLibrary: _, ...oldRow } = {
      ...defaultCloudSettings,
      enabled: true,
    };
    expect(withCloudSettingsDefaults(oldRow)).toEqual({
      ...oldRow,
      sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 1000 },
    });
  });

  it("withCloudSettingsDefaults fills missing sharedLibrary fields one by one", () => {
    expect(
      withCloudSettingsDefaults({
        ...defaultCloudSettings,
        sharedLibrary: { enabled: true },
      }),
    ).toEqual({
      ...defaultCloudSettings,
      sharedLibrary: { enabled: true, nfsExport: "", sizeGb: 1000 },
    });
  });
});
