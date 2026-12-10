import { describe, expect, it } from "bun:test";
import { parseAppManifest } from "../../src/Installer";
import { installed } from "./harness";

describe("parseAppManifest", () => {
  it("reads top-level AppState fields only", () => {
    expect(
      parseAppManifest(
        installed(736260, "Baba Is You", { SizeOnDisk: "88382496" }),
      ),
    ).toEqual({
      appid: "736260",
      Universe: "1",
      name: "Baba Is You",
      StateFlags: "4",
      installdir: "Baba Is You",
      SizeOnDisk: "88382496",
      buildid: "1",
    });
  });

  it("unescapes quotes and backslashes", () => {
    expect(
      parseAppManifest('"AppState"\n{\n\t"name"\t\t"A \\"B\\" \\\\ C"\n}\n'),
    ).toEqual({ name: 'A "B" \\ C' });
  });

  it("rejects text that is not an AppState block", () => {
    for (const text of ["", "garbage", '"Other"\n{\n}\n', '"AppState"\n{\n'])
      expect(parseAppManifest(text)).toBeUndefined();
  });
});
