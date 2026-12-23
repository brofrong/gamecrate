import {
  type EpicLibraryState,
  isEgsAppId,
  isOwnAppId,
  type LibraryEntry,
  type ProtonTier,
  type SteamCollection,
} from "@cg/rpc";

export type StatusFilter = "all" | "ready" | "installing" | "noprofile";
export type SortKey = "recent" | "name" | "playtime";
export type ProtonFilter = "any" | ProtonTier;
export type Chip = "never" | "10h";
/** Магазин: `epic` — игры EGS (`isEgsAppId`), `steam` — все остальные в сетке. */
export type StoreFilter = "all" | "steam" | "epic";

export type Filters = {
  readonly status: StatusFilter;
  readonly sort: SortKey;
  readonly proton: ProtonFilter;
  readonly chips: ReadonlyArray<Chip>;
  readonly q: string;
  readonly store: StoreFilter;
  /** `id` коллекции Steam, пусто — все игры. */
  readonly collection: string;
};

export const DEFAULT_FILTERS: Filters = {
  status: "all",
  sort: "recent",
  proton: "any",
  chips: [],
  q: "",
  store: "all",
  collection: "",
};

const STATUS_VALUES: ReadonlyArray<StatusFilter> = [
  "all",
  "ready",
  "installing",
  "noprofile",
];
const SORT_VALUES: ReadonlyArray<SortKey> = ["recent", "name", "playtime"];
const PROTON_TIERS: ReadonlyArray<ProtonTier> = [
  "platinum",
  "gold",
  "silver",
  "bronze",
  "borked",
  "pending",
];
const CHIP_VALUES: ReadonlyArray<Chip> = ["never", "10h"];
const STORE_VALUES: ReadonlyArray<StoreFilter> = ["all", "steam", "epic"];

const Q_MAX_LENGTH = 100;
const COLLECTION_ID_MAX_LENGTH = 200;

function isStatusFilter(v: unknown): v is StatusFilter {
  return (
    typeof v === "string" &&
    (STATUS_VALUES as ReadonlyArray<string>).includes(v)
  );
}

function isSortKey(v: unknown): v is SortKey {
  return (
    typeof v === "string" && (SORT_VALUES as ReadonlyArray<string>).includes(v)
  );
}

function isProtonTier(v: unknown): v is ProtonTier {
  return (
    typeof v === "string" && (PROTON_TIERS as ReadonlyArray<string>).includes(v)
  );
}

function isStoreFilter(v: unknown): v is StoreFilter {
  return (
    typeof v === "string" && (STORE_VALUES as ReadonlyArray<string>).includes(v)
  );
}

function isChip(v: string): v is Chip {
  return (CHIP_VALUES as ReadonlyArray<string>).includes(v);
}

/** URL search params → фильтры; неизвестные/некорректные значения → умолчания. */
export function parseSearch(search: Record<string, unknown>): Filters {
  const status = isStatusFilter(search.status)
    ? search.status
    : DEFAULT_FILTERS.status;
  const sort = isSortKey(search.sort) ? search.sort : DEFAULT_FILTERS.sort;
  const proton =
    search.proton === "any" || isProtonTier(search.proton)
      ? (search.proton as ProtonFilter)
      : DEFAULT_FILTERS.proton;
  const chips: ReadonlyArray<Chip> =
    typeof search.chips === "string"
      ? search.chips.split(",").filter(isChip)
      : DEFAULT_FILTERS.chips;
  const q =
    typeof search.q === "string"
      ? search.q.slice(0, Q_MAX_LENGTH)
      : DEFAULT_FILTERS.q;
  const store = isStoreFilter(search.store)
    ? search.store
    : DEFAULT_FILTERS.store;
  const collection =
    typeof search.collection === "string"
      ? search.collection.slice(0, COLLECTION_ID_MAX_LENGTH)
      : DEFAULT_FILTERS.collection;
  return { status, sort, proton, chips, q, store, collection };
}

/** Фильтры → URL search params; только поля, отличные от умолчаний. */
export function toSearch(filters: Filters): Record<string, string> {
  const out: Record<string, string> = {};
  if (filters.status !== DEFAULT_FILTERS.status) out.status = filters.status;
  if (filters.sort !== DEFAULT_FILTERS.sort) out.sort = filters.sort;
  if (filters.proton !== DEFAULT_FILTERS.proton) out.proton = filters.proton;
  if (filters.chips.length > 0) out.chips = filters.chips.join(",");
  if (filters.q.length > 0) out.q = filters.q;
  if (filters.store !== DEFAULT_FILTERS.store) out.store = filters.store;
  if (filters.collection !== DEFAULT_FILTERS.collection)
    out.collection = filters.collection;
  return out;
}

/**
 * Число на кнопке «Фильтры»; поиск не считается — его и так видно. Каждый чип — отдельный
 * фильтр.
 */
export function activeFilterCount(filters: Filters): number {
  return (
    (filters.status === DEFAULT_FILTERS.status ? 0 : 1) +
    (filters.sort === DEFAULT_FILTERS.sort ? 0 : 1) +
    (filters.proton === DEFAULT_FILTERS.proton ? 0 : 1) +
    (filters.store === DEFAULT_FILTERS.store ? 0 : 1) +
    (filters.collection === DEFAULT_FILTERS.collection ? 0 : 1) +
    filters.chips.length
  );
}

/** Коллекцию удалили в Steam, а ссылка на неё осталась: показываем все игры. */
export function dropUnknownCollection(
  filters: Filters,
  collections: ReadonlyArray<SteamCollection>,
): Filters {
  return filters.collection === "" ||
    collections.some(({ id }) => id === filters.collection)
    ? filters
    : { ...filters, collection: "" };
}

const collectionsByName = (
  collections: ReadonlyArray<SteamCollection>,
  query: string,
) => {
  const q = query.trim().toLowerCase();
  return q === ""
    ? []
    : collections.filter(({ name }) => name.toLowerCase().includes(q));
};

/**
 * Пустой `id` снимает выбор. Запрос, по которому искали саму коллекцию, при выборе очищается:
 * названия игр он не описывает, и сетка осталась бы пустой.
 */
export function selectCollection(
  filters: Filters,
  id: string,
  collections: ReadonlyArray<SteamCollection>,
): Filters {
  const searched =
    id !== "" && collectionsByName(collections, filters.q).length > 0;
  return { ...filters, collection: id, q: searched ? "" : filters.q };
}

/** Сколько коллекций помещается в ряд под поиском. */
const COLLECTIONS_SHOWN = 6;

/**
 * Ряд под поиском: найденные по запросу, иначе первые. Выбранная видна всегда — без неё непонятно,
 * почему в сетке не все игры. `hidden` — сколько осталось в «Фильтрах».
 */
export function visibleCollections(
  collections: ReadonlyArray<SteamCollection>,
  selected: string,
  query: string,
): {
  readonly shown: ReadonlyArray<SteamCollection>;
  readonly hidden: number;
  readonly found: boolean;
} {
  const matching = collectionsByName(collections, query);
  const found = matching.length > 0;
  const list = found ? matching : collections;
  const first = list.slice(0, COLLECTIONS_SHOWN);
  const current = collections.find(({ id }) => id === selected);
  const shown =
    current === undefined || first.includes(current)
      ? first
      : [...first.slice(0, COLLECTIONS_SHOWN - 1), current];
  return {
    shown,
    hidden: list.filter((collection) => !shown.includes(collection)).length,
    found,
  };
}

export type Section = "ready" | "installing" | "noprofile" | "epicRelink";

type SectionGroup = {
  readonly section: Section;
  readonly entries: ReadonlyArray<LibraryEntry>;
};

/** Магазин, поиск, тир ProtonDB и чипы — одна игра должна удовлетворять всем активным условиям. */
function matchesFilters(entry: LibraryEntry, filters: Filters): boolean {
  if (filters.store !== "all") {
    const store = isEgsAppId(entry.appId) ? "epic" : "steam";
    if (store !== filters.store) return false;
  }
  if (filters.proton !== "any" && entry.protonTier !== filters.proton) {
    return false;
  }
  for (const chip of filters.chips) {
    if (chip === "never" && entry.playtimeMinutes !== 0) return false;
    if (chip === "10h" && entry.playtimeMinutes < 600) return false;
  }
  const q = filters.q.trim().toLowerCase();
  if (q.length > 0 && !entry.name.toLowerCase().includes(q)) return false;
  return true;
}

function compareByName(a: LibraryEntry, b: LibraryEntry): number {
  return a.name.localeCompare(b.name, "ru");
}

function compareByPlaytime(a: LibraryEntry, b: LibraryEntry): number {
  return b.playtimeMinutes - a.playtimeMinutes || compareByName(a, b);
}

function compareByRecent(a: LibraryEntry, b: LibraryEntry): number {
  if (a.lastPlayedAt !== b.lastPlayedAt) {
    if (a.lastPlayedAt === null) return 1;
    if (b.lastPlayedAt === null) return -1;
    if (a.lastPlayedAt > b.lastPlayedAt) return -1;
    if (a.lastPlayedAt < b.lastPlayedAt) return 1;
  }
  return compareByPlaytime(a, b);
}

function sortEntries(
  entries: ReadonlyArray<LibraryEntry>,
  sort: SortKey,
): ReadonlyArray<LibraryEntry> {
  const compare =
    sort === "name"
      ? compareByName
      : sort === "playtime"
        ? compareByPlaytime
        : compareByRecent;
  return [...entries].sort(compare);
}

/**
 * Без Steam-профиля — `noprofile`, кроме игр EGS: у них свой вход. EGS-запись с протухшей
 * привязкой (`epic.state === "relink"`) — `epicRelink`, независимо от `cloud`.
 */
function sectionFor(
  entry: LibraryEntry,
  ctx: {
    readonly steamProfile: boolean;
    readonly epic?: EpicLibraryState | undefined;
  },
): Section {
  if (isEgsAppId(entry.appId)) {
    if (ctx.epic?.state === "relink") return "epicRelink";
    return entry.cloud._tag === "Ready" ? "ready" : "installing";
  }
  if (!ctx.steamProfile) return "noprofile";
  return entry.cloud._tag === "Ready" ? "ready" : "installing";
}

const SECTION_ORDER: ReadonlyArray<Section> = [
  "ready",
  "installing",
  "noprofile",
  "epicRelink",
];

/** В `installing` качающиеся игры идут первыми, затем не установленные. Пустые секции не возвращаются. */
export function applyFilters(
  entries: ReadonlyArray<LibraryEntry>,
  filters: Filters,
  ctx: {
    readonly steamProfile: boolean;
    readonly epic?: EpicLibraryState | undefined;
    readonly collections?: ReadonlyArray<SteamCollection> | undefined;
  },
): ReadonlyArray<SectionGroup> {
  const collection = ctx.collections?.find(
    ({ id }) => id === filters.collection,
  );
  const inCollection =
    collection === undefined ? undefined : new Set(collection.appIds);
  const matched = entries.filter(
    (entry) =>
      inCollection?.has(entry.appId) !== false &&
      matchesFilters(entry, filters),
  );

  const bySection = new Map<Section, LibraryEntry[]>();
  for (const entry of matched) {
    const section = sectionFor(entry, ctx);
    const list = bySection.get(section);
    if (list) {
      list.push(entry);
    } else {
      bySection.set(section, [entry]);
    }
  }

  const result: SectionGroup[] = [];
  for (const section of SECTION_ORDER) {
    if (filters.status !== "all" && filters.status !== section) continue;
    const list = bySection.get(section);
    if (!list || list.length === 0) continue;
    const sorted =
      section === "installing"
        ? [
            ...sortEntries(
              list.filter((entry) => entry.cloud._tag === "Installing"),
              filters.sort,
            ),
            ...sortEntries(
              list.filter((entry) => entry.cloud._tag === "Missing"),
              filters.sort,
            ),
          ]
        : sortEntries(list, filters.sort);
    result.push({ section, entries: sorted });
  }
  return result;
}

/** Сколько игр пройдёт фильтры — для кнопки «Показать N игр». */
export function countMatching(
  entries: ReadonlyArray<LibraryEntry>,
  filters: Filters,
  ctx: {
    readonly steamProfile: boolean;
    readonly epic?: EpicLibraryState | undefined;
    readonly collections?: ReadonlyArray<SteamCollection> | undefined;
  },
): number {
  return applyFilters(entries, filters, ctx).reduce(
    (sum, group) => sum + group.entries.length,
    0,
  );
}

/** Без своих игр: они на «Из ящика» (`/app/crate`), а в библиотеке — только в «Запускал недавно». */
export function libraryGames(
  entries: ReadonlyArray<LibraryEntry>,
): ReadonlyArray<LibraryEntry> {
  return entries.filter((entry) => !isOwnAppId(entry.appId));
}

/** Только игры Steam: свои и EGS тоже лежат в `entries`, но к Steam не относятся. */
export function steamCounts(entries: ReadonlyArray<LibraryEntry>): {
  total: number;
  ready: number;
} {
  const steam = libraryGames(entries).filter(
    (entry) => !isEgsAppId(entry.appId),
  );
  return {
    total: steam.length,
    ready: steam.filter((entry) => entry.cloud._tag === "Ready").length,
  };
}

/** Только игры EGS; «готовы» — уже в облаке (`cloud._tag === "Ready"`). */
export function epicCounts(entries: ReadonlyArray<LibraryEntry>): {
  total: number;
  ready: number;
} {
  const epic = entries.filter((entry) => isEgsAppId(entry.appId));
  return {
    total: epic.length,
    ready: epic.filter((entry) => entry.cloud._tag === "Ready").length,
  };
}
