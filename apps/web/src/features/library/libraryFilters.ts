// Фильтры библиотеки: состояние ⇄ URL search params (`parseSearch`/`toSearch`) и
// применение фильтров/сортировки/группировки к списку игр (`applyFilters`,
// `countMatching`), игры библиотеки без своих (`libraryGames`), счётчики Steam
// (`steamCounts`). Чистая логика без React — используется главной `/app`.
import {
  type EpicLibraryState,
  isEgsAppId,
  isOwnAppId,
  type LibraryEntry,
  type ProtonTier,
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
};

export const DEFAULT_FILTERS: Filters = {
  status: "all",
  sort: "recent",
  proton: "any",
  chips: [],
  q: "",
  store: "all",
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
  return { status, sort, proton, chips, q, store };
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
  return out;
}

/**
 * Сколько фильтров отличаются от умолчаний — число на кнопке «Фильтры». Поиск не
 * считается: он живёт в своей строке, а не в панели. Магазин (`store`) тоже не
 * считается: у него свой переключатель в строке чипов, ни панель, ни шторка «Фильтры»
 * им не управляют и не показывают его — точка/число на кнопке о нём молчит. Каждый
 * чип — отдельный фильтр.
 */
export function activeFilterCount(filters: Filters): number {
  return (
    (filters.status === DEFAULT_FILTERS.status ? 0 : 1) +
    (filters.sort === DEFAULT_FILTERS.sort ? 0 : 1) +
    (filters.proton === DEFAULT_FILTERS.proton ? 0 : 1) +
    filters.chips.length
  );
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
 * Секция карточки: без привязанного Steam-профиля — `noprofile` (игр EGS это не
 * касается — у них свой вход, не Steam); у EGS-записи при протухшей привязке
 * (`epic.state === "relink"`) — `epicRelink`, независимо от `cloud`.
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

/**
 * Применяет поиск/тир/чипы, группирует по секциям (`ready`, `installing` — качающиеся
 * игры первыми, затем ещё не установленные, `noprofile`) и сортирует каждую секцию.
 * Пустые секции не возвращаются.
 */
export function applyFilters(
  entries: ReadonlyArray<LibraryEntry>,
  filters: Filters,
  ctx: {
    readonly steamProfile: boolean;
    readonly epic?: EpicLibraryState | undefined;
  },
): ReadonlyArray<SectionGroup> {
  const matched = entries.filter((entry) => matchesFilters(entry, filters));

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
  },
): number {
  return applyFilters(entries, filters, ctx).reduce(
    (sum, group) => sum + group.entries.length,
    0,
  );
}

/**
 * Игры сетки «Мои игры»: без своих (`isOwnAppId`) — они на «Из ящика» (`/app/crate`), в
 * библиотеке остаются только в «Запускал недавно».
 */
export function libraryGames(
  entries: ReadonlyArray<LibraryEntry>,
): ReadonlyArray<LibraryEntry> {
  return entries.filter((entry) => !isOwnAppId(entry.appId));
}

/**
 * «N игр · M готовы» под подписью Steam (плитка на телефоне, панель Steam): только игры
 * Steam — свои игры (`isOwnAppId`) и игры EGS (`isEgsAppId`) в `entries` тоже, но к
 * Steam отношения не имеют.
 */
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

/**
 * Числа для панели Epic Games: только игры EGS (`isEgsAppId`); «готовы» — уже в
 * облаке (`cloud._tag === "Ready"`). Пара к `steamCounts`.
 */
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
