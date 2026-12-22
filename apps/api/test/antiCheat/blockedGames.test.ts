import { describe, expect, it } from "bun:test";
import { blockedGames } from "../../src/antiCheat/blockedGames";

const entry = (
  status: string,
  anticheats: ReadonlyArray<string>,
  storeIds: { steam?: string; epic?: { namespace: string } },
) => ({ status, anticheats, storeIds });

describe("blockedGames", () => {
  it("берёт Denied и Broken по id Steam и namespace Epic", () => {
    expect(
      blockedGames([
        entry("Denied", ["Vanguard"], { epic: { namespace: "valorant-ns" } }),
        entry("Broken", ["BattlEye"], {
          steam: "578080",
          epic: { namespace: "pubg-ns" },
        }),
        entry("Supported", ["Easy Anti-Cheat"], { steam: "976730" }),
        entry("Running", ["Easy Anti-Cheat"], { steam: "1" }),
        entry("Planned", ["Easy Anti-Cheat"], { steam: "2" }),
        entry("Denied", ["Arkos"], {}),
      ]),
    ).toEqual([
      { store: "epic", storeId: "valorant-ns", antiCheats: ["Vanguard"] },
      { store: "steam", storeId: "578080", antiCheats: ["BattlEye"] },
      { store: "epic", storeId: "pubg-ns", antiCheats: ["BattlEye"] },
    ]);
  });

  it("VAC и PunkBuster — не причина и в списке не называются", () => {
    expect(
      blockedGames([
        entry("Broken", ["PunkBuster"], { steam: "17300" }),
        entry("Broken", ["Punkbuster"], { steam: "32770" }),
        entry("Broken", ["Valve Anti-Cheat"], { steam: "208090" }),
        entry("Broken", [], { steam: "3" }),
        entry("Denied", ["Easy Anti-Cheat", "VAC"], { steam: "252490" }),
      ]),
    ).toEqual([
      { store: "steam", storeId: "252490", antiCheats: ["Easy Anti-Cheat"] },
    ]);
  });

  it("у того же id есть рабочая запись — игры в списке нет", () => {
    const old = entry("Denied", ["Easy Anti-Cheat"], { steam: "393380" });
    const renamed = entry("Running", ["Easy Anti-Cheat"], { steam: "393380" });
    expect(blockedGames([old, renamed])).toEqual([]);
    expect(blockedGames([renamed, old])).toEqual([]);
  });
});
