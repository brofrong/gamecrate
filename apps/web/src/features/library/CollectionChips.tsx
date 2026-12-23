// Коллекции Steam: ряд под поиском и полный список в «Фильтрах» (панель и шторка).
import type { SteamCollection } from "@cg/rpc";
import { visibleCollections } from "@/features/library/libraryFilters";
import { cn } from "@/shared/lib/utils";
import { chipActiveClassName } from "./filterOptions";

function CollectionButton({
  collection,
  active,
  onClick,
  className,
}: {
  collection: SteamCollection;
  active: boolean;
  onClick: () => void;
  className: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      title={collection.name}
      className={cn(
        "flex h-[30px] max-w-[220px] shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-[#cfd3e6] transition-colors hover:text-[#eef1ff]",
        className,
        active && chipActiveClassName,
      )}
    >
      <span className="truncate">{collection.name}</span>
      <span className="text-[#a9afc6]">{collection.appIds.length}</span>
    </button>
  );
}

/** Одна строка: на телефоне прокручивается вбок, от края до края экрана. */
export function CollectionChips({
  collections,
  selected,
  query,
  onSelect,
  onMore,
}: {
  collections: ReadonlyArray<SteamCollection>;
  selected: string;
  query: string;
  /** `found` — кнопка нашлась по поиску: запрос больше не нужен. */
  onSelect: (id: string, found: boolean) => void;
  onMore: () => void;
}) {
  const { shown, hidden, found } = visibleCollections(
    collections,
    selected,
    query,
  );
  return (
    <div
      role="group"
      aria-label="Коллекции Steam"
      className="-mx-4 -mt-3 flex items-center gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:flex-wrap md:overflow-visible md:px-0"
    >
      <span className="shrink-0 text-xs text-[#a9afc6]">
        {found ? "Нашлись коллекции" : "Коллекции"}
      </span>
      {shown.map((collection) => {
        const active = collection.id === selected;
        return (
          <CollectionButton
            key={collection.id}
            collection={collection}
            active={active}
            onClick={() => onSelect(active ? "" : collection.id, found)}
            className="bg-[#13161d]"
          />
        );
      })}
      {hidden > 0 && (
        <button
          type="button"
          onClick={onMore}
          className="h-[30px] shrink-0 rounded-full px-3 text-xs font-medium text-[#a9afc6] hover:text-[#eef1ff]"
        >
          Ещё {hidden}
        </button>
      )}
    </div>
  );
}

/** Коллекций может быть сотня — список прокручивается сам, не растягивая «Фильтры». */
export function CollectionList({
  collections,
  selected,
  onSelect,
}: {
  collections: ReadonlyArray<SteamCollection>;
  selected: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="mb-3 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto p-px">
      {collections.map((collection) => (
        <CollectionButton
          key={collection.id}
          collection={collection}
          active={collection.id === selected}
          onClick={() =>
            onSelect(collection.id === selected ? "" : collection.id)
          }
          className="bg-[#0d0f14]"
        />
      ))}
    </div>
  );
}

export const COLLECTIONS_PENDING =
  "Появятся после следующей игры или установки: их привозит Steam.";
