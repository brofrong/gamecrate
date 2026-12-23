// Фильтры библиотеки: состояние ⇄ URL search params и применение к списку игр.
// Чистая логика без React — используется главной `/app`.
import type { LibraryEntry } from "@cg/rpc";
import { describe, expect, it } from "bun:test";
import {
  activeFilterCount,
  applyFilters,
  countMatching,
  dropUnknownCollection,
  DEFAULT_FILTERS,
  epicCounts,
  type Filters,
  libraryGames,
  parseSearch,
  steamCounts,
  toSearch,
} from "../../../src/features/library/libraryFilters";

function entry(
  overrides: Partial<LibraryEntry> & { appId: number; name: string },
): LibraryEntry {
  return {
    appId: overrides.appId,
    name: overrides.name,
    playtimeMinutes: overrides.playtimeMinutes ?? 0,
    protonTier: overrides.protonTier ?? "platinum",
    coverUrl:
      overrides.coverUrl ?? `https://example.com/${overrides.appId}.jpg`,
    cloud: overrides.cloud ?? { _tag: "Ready" },
    lastPlayedAt: overrides.lastPlayedAt ?? null,
  };
}

describe("parseSearch / toSearch round-trip", () => {
  it("round-trips a fully customized set of filters", () => {
    const f: Filters = {
      status: "ready",
      sort: "name",
      proton: "gold",
      chips: ["never", "10h"],
      q: "portal",
      store: "epic",
      collection: "uc-1",
    };
    expect(parseSearch(toSearch(f))).toEqual(f);
  });

  it("defaults produce an empty search object and round-trip", () => {
    expect(toSearch(DEFAULT_FILTERS)).toEqual({});
    expect(parseSearch({})).toEqual(DEFAULT_FILTERS);
  });
});

describe("parseSearch defaults on garbage input", () => {
  it("falls back to DEFAULT_FILTERS for unknown status/sort", () => {
    expect(parseSearch({ status: "garbage", sort: 42 })).toEqual(
      DEFAULT_FILTERS,
    );
  });

  it("falls back for an unknown proton tier", () => {
    expect(parseSearch({ proton: "nonsense" }).proton).toBe("any");
  });

  it("truncates q to 100 characters", () => {
    const long = "a".repeat(150);
    expect(parseSearch({ q: long }).q).toBe("a".repeat(100));
  });

  it("parses chips from a comma-separated string, dropping unknown tokens", () => {
    expect(parseSearch({ chips: "never,10h,bogus" }).chips).toEqual([
      "never",
      "10h",
    ]);
  });
});

describe("applyFilters sections and order", () => {
  const ready1 = entry({
    appId: 1,
    name: "Alpha",
    cloud: { _tag: "Ready" },
    playtimeMinutes: 100,
  });
  const ready2 = entry({
    appId: 2,
    name: "Beta",
    cloud: { _tag: "Ready" },
    playtimeMinutes: 200,
  });
  const installing = entry({
    appId: 3,
    name: "Gamma",
    cloud: { _tag: "Installing", percent: 40 },
  });
  const missing = entry({
    appId: 4,
    name: "Delta",
    cloud: { _tag: "Missing" },
  });

  it("groups into ready then installing (installing before missing); empty sections omitted", () => {
    const result = applyFilters(
      [ready1, ready2, installing, missing],
      DEFAULT_FILTERS,
      { steamProfile: true },
    );
    expect(result.map((g) => g.section)).toEqual(["ready", "installing"]);
    expect(result[1]?.entries.map((e) => e.appId)).toEqual([3, 4]);
  });

  it("puts everything into noprofile when steamProfile is false", () => {
    const a = entry({ appId: 5, name: "Epsilon" });
    const b = entry({ appId: 6, name: "Zeta" });
    const result = applyFilters([a, b], DEFAULT_FILTERS, {
      steamProfile: false,
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.section).toBe("noprofile");
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([5, 6]);
  });

  it("status filter keeps only the requested section", () => {
    const result = applyFilters(
      [ready1, ready2, installing, missing],
      { ...DEFAULT_FILTERS, status: "installing" },
      { steamProfile: true },
    );
    expect(result.map((g) => g.section)).toEqual(["installing"]);
  });
});

describe("applyFilters sorting", () => {
  const a = entry({
    appId: 1,
    name: "Яблоко",
    playtimeMinutes: 10,
    lastPlayedAt: "2026-10-01T00:00:00.000Z",
  });
  const b = entry({
    appId: 2,
    name: "Берёза",
    playtimeMinutes: 900,
    lastPlayedAt: "2026-10-20T00:00:00.000Z",
  });
  const c = entry({
    appId: 3,
    name: "Вишня",
    playtimeMinutes: 500,
    lastPlayedAt: null,
  });

  it("recent: newest lastPlayedAt first, null last", () => {
    const result = applyFilters([a, b, c], DEFAULT_FILTERS, {
      steamProfile: true,
    });
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([2, 1, 3]);
  });

  it("name: localeCompare('ru') order", () => {
    const result = applyFilters(
      [a, b, c],
      { ...DEFAULT_FILTERS, sort: "name" },
      { steamProfile: true },
    );
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([2, 3, 1]);
  });

  it("playtime: descending, name tiebreak", () => {
    const result = applyFilters(
      [a, b, c],
      { ...DEFAULT_FILTERS, sort: "playtime" },
      { steamProfile: true },
    );
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([2, 3, 1]);
  });

  it("recent ties break on playtime desc, then name", () => {
    const sameDate = "2026-10-20T00:00:00.000Z";
    const x = entry({
      appId: 10,
      name: "Зебра",
      playtimeMinutes: 50,
      lastPlayedAt: sameDate,
    });
    const y = entry({
      appId: 11,
      name: "Антилопа",
      playtimeMinutes: 50,
      lastPlayedAt: sameDate,
    });
    const result = applyFilters([x, y], DEFAULT_FILTERS, {
      steamProfile: true,
    });
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([11, 10]);
  });
});

describe("applyFilters chips", () => {
  const never = entry({ appId: 1, name: "Never", playtimeMinutes: 0 });
  const some = entry({ appId: 2, name: "Some", playtimeMinutes: 300 });
  const tenHours = entry({ appId: 3, name: "Ten", playtimeMinutes: 600 });

  it("never: playtimeMinutes === 0", () => {
    const result = applyFilters(
      [never, some, tenHours],
      { ...DEFAULT_FILTERS, chips: ["never"] },
      { steamProfile: true },
    );
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([1]);
  });

  it("10h: playtimeMinutes >= 600", () => {
    const result = applyFilters(
      [never, some, tenHours],
      { ...DEFAULT_FILTERS, chips: ["10h"] },
      { steamProfile: true },
    );
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([3]);
  });
});

describe("applyFilters search and proton", () => {
  const portal = entry({ appId: 1, name: "Portal 2" });
  const halflife = entry({ appId: 2, name: "Half-Life 2" });

  it("search is case-insensitive and matches a substring of the name", () => {
    const result = applyFilters(
      [portal, halflife],
      { ...DEFAULT_FILTERS, q: "PORTAL" },
      { steamProfile: true },
    );
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([1]);
  });

  it("proton filter keeps only the matching tier", () => {
    const gold = entry({ appId: 3, name: "Gold game", protonTier: "gold" });
    const silver = entry({
      appId: 4,
      name: "Silver game",
      protonTier: "silver",
    });
    const result = applyFilters(
      [gold, silver],
      { ...DEFAULT_FILTERS, proton: "gold" },
      { steamProfile: true },
    );
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([3]);
  });
});

describe("countMatching", () => {
  it("counts entries across all sections that pass the filters", () => {
    const ready1 = entry({ appId: 1, name: "Alpha", cloud: { _tag: "Ready" } });
    const installing = entry({
      appId: 2,
      name: "Beta",
      cloud: { _tag: "Installing", percent: null },
    });
    const missing = entry({
      appId: 3,
      name: "Gamma",
      cloud: { _tag: "Missing" },
    });
    expect(
      countMatching([ready1, installing, missing], DEFAULT_FILTERS, {
        steamProfile: true,
      }),
    ).toBe(3);
  });

  it("respects search and status filters like applyFilters", () => {
    const ready1 = entry({ appId: 1, name: "Alpha", cloud: { _tag: "Ready" } });
    const missing = entry({
      appId: 2,
      name: "Beta",
      cloud: { _tag: "Missing" },
    });
    expect(
      countMatching(
        [ready1, missing],
        { ...DEFAULT_FILTERS, status: "ready" },
        { steamProfile: true },
      ),
    ).toBe(1);
  });
});

describe("applyFilters performance", () => {
  it("filters 2000 entries with a search query in under 50ms", () => {
    const entries: LibraryEntry[] = Array.from({ length: 2000 }, (_, i) =>
      entry({
        appId: i,
        name: `Game ${i}`,
        playtimeMinutes: i % 1000,
        cloud:
          i % 3 === 0
            ? { _tag: "Ready" }
            : i % 3 === 1
              ? { _tag: "Installing", percent: i % 100 }
              : { _tag: "Missing" },
        lastPlayedAt:
          i % 2 === 0
            ? `2026-10-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`
            : null,
      }),
    );
    const start = performance.now();
    applyFilters(
      entries,
      { ...DEFAULT_FILTERS, q: "a" },
      {
        steamProfile: true,
      },
    );
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(50);
  });
});

describe("activeFilterCount", () => {
  it("умолчания — 0, поиск не считается", () => {
    expect(activeFilterCount(DEFAULT_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, q: "zelda" })).toBe(0);
  });

  it("статус, сортировка, Proton и каждый чип считаются по одному", () => {
    expect(
      activeFilterCount({
        status: "ready",
        sort: "name",
        proton: "gold",
        chips: ["never", "10h"],
        q: "",
        store: "all",
        collection: "",
      }),
    ).toBe(5);
  });
});

describe("own games", () => {
  const own = (appId: number, name: string) =>
    entry({
      appId,
      name,
      protonTier: "pending",
      coverUrl: `/own-games/${appId}/cover.jpg`,
    });

  it("старый адрес status=free разбирается как «все»", () => {
    expect(parseSearch({ status: "free" })).toEqual(DEFAULT_FILTERS);
  });

  it("libraryGames оставляет только игры Steam — свои живут в «Из ящика»", () => {
    const portal = entry({ appId: 620, name: "Portal 2" });
    expect(libraryGames([portal, own(1900000001, "Ocarina of Time")])).toEqual([
      portal,
    ]);
  });
});

describe("EGS games", () => {
  const egs = (
    overrides: Partial<LibraryEntry> & { appId: number; name: string },
  ) => entry({ coverUrl: "", ...overrides });

  it("EGS game of a user without Steam profile is not in noprofile", () => {
    const game = egs({ appId: 1800000001, name: "Alan Wake 2" });
    const result = applyFilters([game], DEFAULT_FILTERS, {
      steamProfile: false,
    });
    expect(result.map((g) => g.section)).not.toContain("noprofile");
    expect(result[0]?.section).toBe("ready");
    expect(result[0]?.entries.map((e) => e.appId)).toEqual([1800000001]);
  });

  it("relink puts EGS games into epicRelink", () => {
    const game = egs({ appId: 1800000002, name: "Control" });
    const result = applyFilters([game], DEFAULT_FILTERS, {
      steamProfile: true,
      epic: { state: "relink", syncing: false },
    });
    expect(result.map((g) => g.section)).toEqual(["epicRelink"]);
  });

  it("counts include EGS games", () => {
    // Проверяется сам счёт `countMatching` (его берёт «Показать N игр» у карточек EGS),
    // а не `libraryGames`, которая чужие записи не отфильтровывает.
    const portal = entry({
      appId: 620,
      name: "Portal 2",
      cloud: { _tag: "Ready" },
    });
    const game = egs({
      appId: 1800000003,
      name: "Fortnite",
      cloud: { _tag: "Ready" },
    });
    expect(
      countMatching([portal, game], DEFAULT_FILTERS, { steamProfile: true }),
    ).toBe(2);
  });

  it("steamCounts не считает игры EGS", () => {
    const portal = entry({
      appId: 620,
      name: "Portal 2",
      cloud: { _tag: "Ready" },
    });
    const game = egs({
      appId: 1800000004,
      name: "Hades",
      cloud: { _tag: "Ready" },
    });
    expect(steamCounts([portal, game])).toEqual({ total: 1, ready: 1 });
  });

  it("epicCounts считает только игры EGS, готовые — по cloud Ready", () => {
    const portal = entry({
      appId: 620,
      name: "Portal 2",
      cloud: { _tag: "Ready" },
    });
    const hades = egs({
      appId: 1800000005,
      name: "Hades",
      cloud: { _tag: "Ready" },
    });
    const control = egs({
      appId: 1800000006,
      name: "Control",
      cloud: { _tag: "Missing" },
    });
    expect(epicCounts([portal, hades, control])).toEqual({
      total: 2,
      ready: 1,
    });
  });
});

describe("store filter", () => {
  const portal = entry({
    appId: 620,
    name: "Portal 2",
    cloud: { _tag: "Ready" },
  });
  const doom = entry({
    appId: 379720,
    name: "DOOM",
    cloud: { _tag: "Missing" },
  });
  const hades = entry({
    appId: 1800000007,
    name: "Hades",
    coverUrl: "",
    cloud: { _tag: "Ready" },
  });
  const ids = (groups: ReturnType<typeof applyFilters>) =>
    groups.flatMap((g) => g.entries.map((e) => e.appId)).sort((a, b) => a - b);

  it("store пишется в URL только когда не all", () => {
    expect(toSearch({ ...DEFAULT_FILTERS, store: "steam" })).toEqual({
      store: "steam",
    });
    expect(toSearch(DEFAULT_FILTERS)).toEqual({});
  });

  it("неизвестный store читается как all", () => {
    expect(parseSearch({ store: "origin" }).store).toBe("all");
  });

  it("выбранный магазин — активный фильтр", () => {
    expect(activeFilterCount({ ...DEFAULT_FILTERS, store: "epic" })).toBe(1);
  });

  it("store: epic оставляет только игры EGS, store: steam — только Steam", () => {
    const ctx = { steamProfile: true };
    expect(
      ids(
        applyFilters(
          [portal, doom, hades],
          { ...DEFAULT_FILTERS, store: "epic" },
          ctx,
        ),
      ),
    ).toEqual([1800000007]);
    expect(
      ids(
        applyFilters(
          [portal, doom, hades],
          { ...DEFAULT_FILTERS, store: "steam" },
          ctx,
        ),
      ),
    ).toEqual([620, 379720]);
  });

  it("store: steam + статус ready — пересечение, без раздела epicRelink", () => {
    const result = applyFilters(
      [portal, doom, hades],
      { ...DEFAULT_FILTERS, store: "steam", status: "ready" },
      { steamProfile: true, epic: { state: "relink", syncing: false } },
    );
    expect(result.map((g) => g.section)).toEqual(["ready"]);
    expect(ids(result)).toEqual([620]);
  });
});

describe("коллекции Steam", () => {
  const collections = [{ id: "uc-1", name: "Хорроры", appIds: [2, 3] }];
  const list = [
    entry({ appId: 1, name: "Alan Wake" }),
    entry({ appId: 2, name: "Alien" }),
    entry({ appId: 3, name: "Outlast" }),
  ];
  const shown = (filters: Partial<Filters>) =>
    applyFilters(
      list,
      { ...DEFAULT_FILTERS, ...filters },
      { steamProfile: true, collections },
    ).flatMap((group) => group.entries.map(({ appId }) => appId));

  it("только игры коллекции, вместе с поиском — пересечение", () => {
    expect(shown({ collection: "uc-1" })).toEqual([2, 3]);
    expect(shown({ collection: "uc-1", q: "al" })).toEqual([2]);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, collection: "uc-1" })).toBe(
      1,
    );
  });

  it("удалённая в Steam коллекция не фильтрует", () => {
    expect(shown({ collection: "uc-gone" })).toEqual([1, 2, 3]);
    const known = { ...DEFAULT_FILTERS, collection: "uc-1" };
    expect(dropUnknownCollection(known, collections)).toBe(known);
    expect(dropUnknownCollection(known, [])).toEqual(DEFAULT_FILTERS);
  });
});
