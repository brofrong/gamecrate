// Контролируемый компонент: про URL не знает, адрес хранит `MyGamesPage`. На планшете и
// десктопе фильтры панели применяются сразу, на телефоне открывается шторка `FilterSheet`.
// Строка поиска прилипает под полосой запущенной игры (`--stage-dock` пишет `useStageMotion`),
// поэтому обёртки вокруг неё и чипов нет: `sticky` живёт только внутри родителя.
import type { SteamCollection } from "@cg/rpc";
import { Search, SlidersHorizontal } from "lucide-react";
import { type Ref, useEffect, useRef, useState } from "react";
import {
  CollectionChips,
  CollectionList,
  COLLECTIONS_PENDING,
} from "@/features/library/CollectionChips";
import {
  activeFilterCount,
  type Chip,
  DEFAULT_FILTERS,
  type Filters,
  type ProtonFilter,
  selectCollection,
  type SortKey,
  type StatusFilter,
} from "@/features/library/libraryFilters";
import { ProtonHeading } from "@/features/library/ProtonHeading";
import { cn } from "@/shared/lib/utils";
import {
  chipActiveClassName,
  PROTON_OPTIONS,
  STORE_OPTIONS,
} from "./filterOptions";

/** Ниже этой ширины вместо панели под кнопкой открывается шторка (Tailwind `md`). */
const SHEET_MEDIA_QUERY = "(max-width: 767px)";

const STATUS_OPTIONS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "все" },
  { value: "ready", label: "готовы" },
  { value: "installing", label: "нужна установка" },
  { value: "noprofile", label: "нужен вход в Steam" },
];

const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "recent", label: "по последней активности" },
  { value: "name", label: "по названию" },
  { value: "playtime", label: "по времени в игре" },
];

const PLAYTIME_CHIPS: ReadonlyArray<{ value: Chip; label: string }> = [
  { value: "never", label: "Не запускались" },
  { value: "10h", label: "Больше 10 ч в игре" },
];

const STATUS_CHIPS: ReadonlyArray<{
  value: StatusFilter;
  label: string;
  dot: string;
}> = [
  { value: "ready", label: "Готовы к запуску", dot: "bg-[#3ddc97]" },
  { value: "installing", label: "Нужна установка", dot: "bg-[#ffd166]" },
];

/**
 * Сравнение фильтров целиком (включая порядок `chips`) — для точки на кнопке
 * «Фильтры» на телефоне (`MyGamesPage`).
 */
export function filtersEqual(a: Filters, b: Filters): boolean {
  return (
    a.status === b.status &&
    a.sort === b.sort &&
    a.proton === b.proton &&
    a.q === b.q &&
    a.store === b.store &&
    a.collection === b.collection &&
    a.chips.length === b.chips.length &&
    a.chips.every((chip, i) => chip === b.chips[i])
  );
}

const chipClassName =
  "flex h-[30px] items-center gap-1.5 whitespace-nowrap rounded-full bg-[#13161d] px-3 text-xs font-medium text-[#cfd3e6] transition-colors disabled:cursor-not-allowed disabled:opacity-50";

const optionClassName =
  "h-8 rounded-full bg-[#0d0f14] px-3 text-xs font-medium text-[#cfd3e6] transition-colors";

function GroupTitle({ children }: { children: string }) {
  return (
    <h3 className="mb-1.5 text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
      {children}
    </h3>
  );
}

function OptionRow<T extends string>({
  options,
  selected,
  onSelect,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <div className="mb-3 flex flex-wrap gap-1.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={selected === option.value}
          onClick={() => onSelect(option.value)}
          className={cn(
            optionClassName,
            selected === option.value && chipActiveClassName,
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Панель под кнопкой «Фильтры»: всё применяется сразу через `onChange`. */
function FilterPanel({
  filters,
  storeVisible,
  collections,
  onCollectionSelect,
  onChange,
  onClose,
}: {
  filters: Filters;
  storeVisible: boolean;
  collections: ReadonlyArray<SteamCollection> | undefined;
  onCollectionSelect: (id: string) => void;
  onChange: (next: Filters) => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    function onMouseDown(event: MouseEvent) {
      const root = panelRef.current?.parentElement;
      if (root && event.target instanceof Node && !root.contains(event.target))
        onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [onClose]);

  function toggleChip(chip: Chip) {
    const has = filters.chips.includes(chip);
    onChange({
      ...filters,
      chips: has
        ? filters.chips.filter((c) => c !== chip)
        : [...filters.chips, chip],
    });
  }

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Фильтры"
      className="absolute top-full right-0 z-40 mt-2 max-h-[calc(100dvh-11rem)] w-[360px] overflow-y-auto rounded-2xl bg-[#1b1f2b] p-4 shadow-[0_16px_40px_rgba(0,0,0,.5)] ring-1 ring-white/10"
    >
      <GroupTitle>Сортировка</GroupTitle>
      <OptionRow
        options={SORT_OPTIONS}
        selected={filters.sort}
        onSelect={(sort) => onChange({ ...filters, sort })}
      />
      {collections === undefined ? (
        <>
          <GroupTitle>Коллекции Steam</GroupTitle>
          <p className="mb-3 text-xs text-[#a9afc6]">{COLLECTIONS_PENDING}</p>
        </>
      ) : (
        collections.length > 0 && (
          <>
            <GroupTitle>Коллекции Steam</GroupTitle>
            <CollectionList
              collections={collections}
              selected={filters.collection}
              onSelect={onCollectionSelect}
            />
          </>
        )
      )}
      <GroupTitle>Статус</GroupTitle>
      <OptionRow
        options={STATUS_OPTIONS}
        selected={filters.status}
        onSelect={(status) => onChange({ ...filters, status })}
      />
      {storeVisible && (
        <>
          <GroupTitle>Магазин</GroupTitle>
          <OptionRow
            options={STORE_OPTIONS}
            selected={filters.store}
            onSelect={(store) => onChange({ ...filters, store })}
          />
        </>
      )}
      <GroupTitle>Время в игре</GroupTitle>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {PLAYTIME_CHIPS.map((chip) => {
          const active = filters.chips.includes(chip.value);
          return (
            <button
              key={chip.value}
              type="button"
              aria-pressed={active}
              onClick={() => toggleChip(chip.value)}
              className={cn(optionClassName, active && chipActiveClassName)}
            >
              {chip.label}
            </button>
          );
        })}
      </div>
      <ProtonHeading className="mb-1.5" />
      <OptionRow<ProtonFilter>
        options={PROTON_OPTIONS}
        selected={filters.proton}
        onSelect={(proton) => onChange({ ...filters, proton })}
      />
      <div className="flex items-center justify-between border-t border-white/10 pt-3">
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_FILTERS, q: filters.q })}
          className="text-sm font-medium text-[#8a90a8] hover:text-[#eef1ff]"
        >
          Сбросить
        </button>
        <button
          type="button"
          onClick={onClose}
          className="text-sm font-semibold text-brand-accent"
        >
          Готово
        </button>
      </div>
    </div>
  );
}

export function FilterBar({
  filters,
  onChange,
  onOpenSheet,
  total,
  focusSearch,
  hasEpicGames,
  collections,
  dockRef,
}: {
  filters: Filters;
  onChange: (next: Filters) => void;
  /** На телефоне кнопка «Фильтры» открывает шторку вместо панели. */
  onOpenSheet: () => void;
  total: number;
  focusSearch?: boolean;
  /**
   * Есть ли в сетке игры EGS. Без них переключатель магазина не нужен — кроме
   * случая, когда `store` уже выбран (ссылка `?store=epic`): тогда его надо
   * уметь сбросить.
   */
  hasEpicGames: boolean;
  /** `undefined` — ещё не прочитаны из Steam: в панели подсказка, когда появятся. */
  collections: ReadonlyArray<SteamCollection> | undefined;
  /** Прилипающая строка: под неё подводят начало списка. */
  dockRef?: Ref<HTMLDivElement>;
}) {
  const [query, setQuery] = useState(filters.q);
  const [panelOpen, setPanelOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Внешний сброс/изменение `filters.q` должен отразиться в поле — компонент
  // контролируемый.
  useEffect(() => {
    setQuery(filters.q);
  }, [filters.q]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function handleSearchChange(value: string) {
    setQuery(value);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onChange({ ...filters, q: value });
    }, 150);
  }

  function onCollectionSelect(id: string) {
    // Отложенный поиск со старыми фильтрами отменил бы выбор.
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    const next = selectCollection(
      { ...filters, q: query },
      id,
      collections ?? [],
    );
    setQuery(next.q);
    onChange(next);
  }

  function toggleStatusChip(value: StatusFilter) {
    onChange({ ...filters, status: filters.status === value ? "all" : value });
  }

  function openFilters(toggle: boolean) {
    if (window.matchMedia(SHEET_MEDIA_QUERY).matches) {
      onOpenSheet();
      return;
    }
    setPanelOpen((open) => !toggle || !open);
  }

  const activeCount = activeFilterCount(filters);
  const storeVisible = hasEpicGames || filters.store !== "all";

  return (
    <>
      <div
        ref={dockRef}
        data-testid="filter-dock"
        className="sticky top-[var(--stage-dock,12px)] z-20 -mb-3 flex items-center gap-2 before:absolute before:-inset-x-4 md:before:-inset-x-6 before:-top-[var(--stage-dock,12px)] before:-bottom-4 before:-z-10 before:bg-[linear-gradient(#0d0f14_calc(100%-1rem),transparent)] before:content-['']"
      >
        <div className="relative flex h-12 min-w-0 flex-1 items-center gap-3 rounded-full bg-[#1b1f2b] px-4 ring-1 ring-white/15 ring-inset focus-within:ring-2 focus-within:ring-brand-accent md:px-5">
          <Search aria-hidden className="size-5 shrink-0 text-[#c2c8dd]" />
          <input
            ref={searchRef}
            aria-label="Найти игру"
            autoFocus={focusSearch}
            placeholder={`Найти среди ${total} игр`}
            value={query}
            onChange={(e) => handleSearchChange(e.target.value)}
            className="w-full min-w-0 bg-transparent text-base text-[#eef1ff] outline-none placeholder:text-[#a9afc6]"
          />
          <span
            aria-hidden
            className="hidden rounded-md bg-white/7 px-1.5 py-0.5 font-mono text-xs text-[#a9afc6] md:inline"
          >
            ⌘K
          </span>
        </div>
        <div className="relative shrink-0">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={panelOpen}
            onClick={() => openFilters(true)}
            className={cn(
              "flex h-12 items-center gap-2.5 rounded-full bg-[#1b1f2b] px-4 text-[15px] font-semibold text-[#eef1ff] ring-1 ring-white/15 transition-colors ring-inset hover:bg-[#262b3a] md:px-5",
              (panelOpen || activeCount > 0) && chipActiveClassName,
            )}
          >
            <SlidersHorizontal aria-hidden className="size-4" />
            Фильтры
            {activeCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-accent px-1.5 text-[11px] font-bold text-[#0d0f14]">
                {activeCount}
              </span>
            )}
          </button>
          {panelOpen && (
            <FilterPanel
              filters={filters}
              storeVisible={storeVisible}
              collections={collections}
              onCollectionSelect={onCollectionSelect}
              onChange={onChange}
              onClose={() => setPanelOpen(false)}
            />
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {storeVisible && (
          <div
            role="group"
            aria-label="Магазин"
            className="flex h-[30px] items-center rounded-full bg-[#13161d] p-0.5"
          >
            {STORE_OPTIONS.map((option) => {
              const active = filters.store === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (!active) onChange({ ...filters, store: option.value });
                  }}
                  className={cn(
                    "h-[26px] whitespace-nowrap rounded-full px-3 text-xs font-medium text-[#cfd3e6] transition-colors hover:text-[#eef1ff]",
                    active && chipActiveClassName,
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
        {STATUS_CHIPS.map((chip) => {
          const active = filters.status === chip.value;
          return (
            <button
              key={chip.value}
              type="button"
              aria-pressed={active}
              onClick={() => toggleStatusChip(chip.value)}
              className={cn(chipClassName, active && chipActiveClassName)}
            >
              <span
                aria-hidden
                className={cn("size-1.5 rounded-sm", chip.dot)}
              />
              {chip.label}
            </button>
          );
        })}
        {activeCount > 0 && (
          <button
            type="button"
            onClick={() => onChange({ ...DEFAULT_FILTERS, q: filters.q })}
            className="h-[30px] rounded-full px-3 text-xs font-medium text-[#8a90a8] hover:text-[#eef1ff]"
          >
            Сбросить
          </button>
        )}
      </div>
      {collections !== undefined && collections.length > 0 && (
        <CollectionChips
          collections={collections}
          selected={filters.collection}
          query={filters.q}
          onSelect={onCollectionSelect}
          onMore={() => openFilters(false)}
        />
      )}
    </>
  );
}
