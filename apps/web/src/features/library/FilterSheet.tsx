// Шторка владеет черновиком: он создаётся из `filters` при каждом открытии (при
// `open === false` содержимое размонтировано) и применяется только «Показать N игр».
// `Escape` или клик по затемнению отбрасывают черновик, `onApply` не вызывается.
import type { SteamCollection } from "@cg/rpc";
import { useEffect, useState } from "react";
import {
  CollectionList,
  COLLECTIONS_PENDING,
} from "@/features/library/CollectionChips";
import {
  type Chip,
  DEFAULT_FILTERS,
  type Filters,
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

const STATUS_SEGMENTS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "Все" },
  { value: "ready", label: "Готовы" },
  { value: "installing", label: "Установка" },
  { value: "noprofile", label: "Вход" },
];

const SORT_SEGMENTS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: "recent", label: "Активность" },
  { value: "name", label: "Название" },
  { value: "playtime", label: "Время в игре" },
];

const EXTRA_CHIPS: ReadonlyArray<{ value: Chip; label: string }> = [
  { value: "never", label: "Не запускались" },
  { value: "10h", label: "Больше 10 ч" },
];

const segmentClassName =
  "flex-1 rounded-[9px] px-2 py-2 text-xs font-semibold text-[#8a90a8] transition-colors";
const segmentActiveClassName = "bg-[#1a1d26] text-[#eef1ff]";

const chipClassName =
  "flex h-[30px] items-center rounded-full bg-[#0d0f14] px-3 text-xs font-medium text-[#cfd3e6] transition-colors disabled:cursor-not-allowed disabled:opacity-50";

/** Отдельный компонент, чтобы `useState(filters)` заново брал черновик при каждом открытии. */
function FilterSheetContent({
  filters,
  storeVisible,
  collections,
  onApply,
  onClose,
  countFor,
}: {
  filters: Filters;
  /** Без игр Epic выбирать магазин незачем. */
  storeVisible: boolean;
  /** `undefined` — ещё не прочитаны из Steam. */
  collections: ReadonlyArray<SteamCollection> | undefined;
  onApply: (next: Filters) => void;
  onClose: () => void;
  countFor: (f: Filters) => number;
}) {
  const [draft, setDraft] = useState<Filters>(filters);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function toggleChip(chip: Chip) {
    setDraft((prev) => {
      const has = prev.chips.includes(chip);
      return {
        ...prev,
        chips: has
          ? prev.chips.filter((c) => c !== chip)
          : [...prev.chips, chip],
      };
    });
  }

  return (
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        aria-label="Закрыть фильтры"
        onClick={onClose}
        className="absolute inset-0 bg-black/55"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Фильтры"
        className="absolute inset-x-0 bottom-0 max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-t-3xl bg-[#13161d] p-4 pb-7"
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold text-[#eef1ff]">Фильтры</h2>
          <button
            type="button"
            onClick={() =>
              setDraft((prev) => ({ ...DEFAULT_FILTERS, q: prev.q }))
            }
            className="text-sm font-semibold text-brand-accent"
          >
            Сбросить
          </button>
        </div>

        <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
          Статус
        </h3>
        <div className="mb-3 flex gap-1 rounded-xl bg-[#0d0f14] p-1">
          {STATUS_SEGMENTS.map((segment) => (
            <button
              key={segment.value}
              type="button"
              aria-pressed={draft.status === segment.value}
              onClick={() =>
                setDraft((prev) => ({ ...prev, status: segment.value }))
              }
              className={cn(
                segmentClassName,
                draft.status === segment.value && segmentActiveClassName,
              )}
            >
              {segment.label}
            </button>
          ))}
        </div>

        <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
          Сортировка
        </h3>
        <div className="mb-3 flex gap-1 rounded-xl bg-[#0d0f14] p-1">
          {SORT_SEGMENTS.map((segment) => (
            <button
              key={segment.value}
              type="button"
              aria-pressed={draft.sort === segment.value}
              onClick={() =>
                setDraft((prev) => ({ ...prev, sort: segment.value }))
              }
              className={cn(
                segmentClassName,
                draft.sort === segment.value && segmentActiveClassName,
              )}
            >
              {segment.label}
            </button>
          ))}
        </div>

        {(collections === undefined || collections.length > 0) && (
          <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
            Коллекции Steam
          </h3>
        )}
        {collections === undefined ? (
          <p className="mb-3 text-xs text-[#a9afc6]">{COLLECTIONS_PENDING}</p>
        ) : (
          collections.length > 0 && (
            <CollectionList
              collections={collections}
              selected={draft.collection}
              onSelect={(id) =>
                setDraft((prev) => selectCollection(prev, id, collections))
              }
            />
          )
        )}

        {storeVisible && (
          <>
            <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
              Магазин
            </h3>
            <div className="mb-3 flex gap-1 rounded-xl bg-[#0d0f14] p-1">
              {STORE_OPTIONS.map((segment) => (
                <button
                  key={segment.value}
                  type="button"
                  aria-pressed={draft.store === segment.value}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, store: segment.value }))
                  }
                  className={cn(
                    segmentClassName,
                    draft.store === segment.value && segmentActiveClassName,
                  )}
                >
                  {segment.label}
                </button>
              ))}
            </div>
          </>
        )}

        <ProtonHeading className="mb-2" />
        <div className="mb-3 flex flex-wrap gap-1.5">
          {PROTON_OPTIONS.map((chip) => (
            <button
              key={chip.value}
              type="button"
              aria-pressed={draft.proton === chip.value}
              onClick={() =>
                setDraft((prev) => ({ ...prev, proton: chip.value }))
              }
              className={cn(
                chipClassName,
                draft.proton === chip.value && chipActiveClassName,
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <h3 className="mb-2 text-[11px] font-semibold tracking-wider text-[#8a90a8] uppercase">
          Ещё
        </h3>
        <div className="mb-4 flex flex-wrap gap-1.5">
          {EXTRA_CHIPS.map((chip) => (
            <button
              key={chip.value}
              type="button"
              aria-pressed={draft.chips.includes(chip.value)}
              onClick={() => toggleChip(chip.value)}
              className={cn(
                chipClassName,
                draft.chips.includes(chip.value) && chipActiveClassName,
              )}
            >
              {chip.label}
            </button>
          ))}
        </div>

        {/* Подложка закрывает и нижний отступ шторки: иначе под кнопкой видно список. */}
        <div className="sticky -bottom-7 -mx-4 -mb-7 bg-[#13161d] px-4 pt-3 pb-7">
          <button
            type="button"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
            className="h-[46px] w-full rounded-full bg-gradient-to-br from-brand-accent via-brand-accent-2 to-brand-accent-3 text-sm font-bold text-brand-on-accent"
          >
            Показать {countFor(draft)} игр
          </button>
        </div>
      </div>
    </div>
  );
}

export function FilterSheet({
  open,
  filters,
  storeVisible,
  collections,
  onApply,
  onClose,
  countFor,
}: {
  open: boolean;
  filters: Filters;
  /** Без игр Epic выбирать магазин незачем. */
  storeVisible: boolean;
  /** `undefined` — ещё не прочитаны из Steam. */
  collections: ReadonlyArray<SteamCollection> | undefined;
  onApply: (next: Filters) => void;
  onClose: () => void;
  countFor: (f: Filters) => number;
}) {
  if (!open) return null;
  return (
    <FilterSheetContent
      filters={filters}
      storeVisible={storeVisible}
      collections={collections}
      onApply={onApply}
      onClose={onClose}
      countFor={countFor}
    />
  );
}
