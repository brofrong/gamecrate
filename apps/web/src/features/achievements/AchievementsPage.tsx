import type { AchievementList, AchievementView } from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import { achievementsAtom } from "@/features/achievements/rpc";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { useStalled } from "@/shared/lib/useStalled";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";
import { AchievementDialog } from "./AchievementDialog";
import { Badge, type BadgeState } from "./Badge";
import { ProgressBar } from "./ProgressBar";
import { progressText, SECTIONS } from "./text";
import { useUnopened } from "./useNewAchievements";

type Tagged<Tag extends AchievementView["_tag"]> = Extract<
  AchievementView,
  { _tag: Tag }
>;

type Filter = "all" | "opened" | "locked";

const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "Все"],
  ["opened", "Открытые"],
  ["locked", "Закрытые"],
];

const NEAR_COUNT = 3;
const NEAR_SHARE = 0.01;
/** Сколько запечатанных помещается в блок «Новые» на телефоне. */
const NEW_SHOWN = 3;

const isOpened = (item: AchievementView): item is Tagged<"Opened"> =>
  item._tag === "Opened";
const isSealed = (item: AchievementView): item is Tagged<"Sealed"> =>
  item._tag === "Sealed";

const nearest = (items: ReadonlyArray<AchievementView>) =>
  items
    .flatMap((item) => {
      if (item._tag !== "Locked" || item.progress === null) return [];
      const { progress } = item;
      const share = progress.value / progress.target;
      return share >= NEAR_SHARE ? [{ item, progress, share }] : [];
    })
    .toSorted((a, b) => b.share - a.share)
    .slice(0, NEAR_COUNT);

const BADGE_STATES: Readonly<Record<AchievementView["_tag"], BadgeState>> = {
  Opened: "open",
  Sealed: "sealed",
  Locked: "locked",
  Hidden: "secret",
};

const captions = (item: AchievementView, now: Date) => {
  switch (item._tag) {
    case "Opened":
      return [item.name, formatRelativeDate(item.earnedAt, now)] as const;
    case "Sealed":
      return ["Новая", "Нажми, чтобы открыть"] as const;
    case "Hidden":
      return ["Секретная", "Узнаешь, когда получишь"] as const;
    case "Locked":
      return [item.name, item.how] as const;
  }
};

const cardClassName =
  "rounded-2xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/60";

function Tile({
  item,
  now,
  onSelect,
}: {
  item: AchievementView;
  now: Date;
  onSelect: (item: AchievementView) => void;
}) {
  const [title, text] = captions(item, now);
  const progress = item._tag === "Locked" ? item.progress : null;
  return (
    <button
      type="button"
      onClick={() => onSelect(item)}
      className={cn(
        cardClassName,
        "flex flex-col items-center gap-0.5 text-center transition-transform duration-200 motion-safe:hover:-translate-y-1",
      )}
    >
      <Badge
        id={item._tag === "Hidden" ? undefined : item.id}
        rarity={item.rarity}
        state={BADGE_STATES[item._tag]}
        className="max-w-[124px]"
      />
      <b className="mt-1.5 text-[13.5px] leading-tight md:text-[15px]">
        {title}
      </b>
      <span className="text-[13px] leading-snug text-[#9aa1bb]">{text}</span>
      {progress !== null && (
        <span className="mt-1 flex w-[84px] flex-col gap-1 text-xs text-[#c3c9e2]">
          <ProgressBar progress={progress} />
          {progressText(progress)}
        </span>
      )}
    </button>
  );
}

function NewBlock({
  sealed,
  onSelect,
}: {
  sealed: ReadonlyArray<Tagged<"Sealed">>;
  onSelect: (item: AchievementView) => void;
}) {
  const [first] = sealed;
  if (first === undefined) return null;
  const title =
    sealed.length === 1 ? "Новая ачивка" : `Новые ачивки: ${sealed.length}`;
  return (
    <section
      aria-label={title}
      className="flex flex-1 flex-wrap items-center gap-x-6 gap-y-4 rounded-[22px] bg-[image:var(--stage-gradient)] p-6"
    >
      <div className="flex gap-2.5">
        {sealed.slice(0, NEW_SHOWN).map((item) => (
          <button
            key={item.id}
            type="button"
            aria-label="Открыть новую ачивку"
            onClick={() => onSelect(item)}
            className={cn(cardClassName, "w-[clamp(72px,22vw,108px)]")}
          >
            <Badge id={item.id} rarity={item.rarity} state="sealed" />
          </button>
        ))}
      </div>
      <div className="flex min-w-[180px] flex-1 flex-col items-start gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-[-0.02em]">{title}</h2>
          <p className="text-[15px] text-white/80">
            Нажми, чтобы узнать, что внутри.
          </p>
        </div>
        <Button
          size="lg"
          className="bg-white text-[#0d0f14] hover:bg-white/90"
          onClick={() => onSelect(first)}
        >
          Открыть
        </Button>
      </div>
    </section>
  );
}

function NearBlock({
  near,
  onSelect,
}: {
  near: ReturnType<typeof nearest>;
  onSelect: (item: AchievementView) => void;
}) {
  if (near.length === 0) return null;
  return (
    <section
      aria-label="Почти готово"
      className="flex flex-1 flex-col gap-2 rounded-[22px] bg-[#13161d] p-5"
    >
      <h2 className="text-xl font-bold">Почти готово</h2>
      {near.map(({ item, progress }) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onSelect(item)}
          className={cn(
            cardClassName,
            "grid grid-cols-[54px_minmax(0,1fr)] items-center gap-3.5 py-1 text-left",
          )}
        >
          <span className="col-start-2 row-start-1 flex flex-col gap-1.5">
            <span className="flex items-baseline justify-between gap-2">
              <b className="text-[15px]">{item.name}</b>
              <span className="text-sm whitespace-nowrap text-[#9aa1bb]">
                {progressText(progress)}
              </span>
            </span>
            <ProgressBar progress={progress} />
          </span>
          <Badge
            id={item.id}
            rarity={item.rarity}
            state="locked"
            className="col-start-1 row-start-1"
          />
        </button>
      ))}
    </section>
  );
}

function Sections({
  items,
  filter,
  onSelect,
}: {
  items: ReadonlyArray<AchievementView>;
  filter: Filter;
  onSelect: (item: AchievementView) => void;
}) {
  const now = new Date();
  if (filter === "opened" && !items.some(isOpened))
    return (
      <p className="rounded-[22px] bg-[#13161d] p-6 text-[#aab0c6]">
        Пока ни одной. Сыграй хотя бы минуту, и появится первая.
      </p>
    );
  return SECTIONS.map(([id, title]) => {
    const all = items.filter(({ section }) => section === id);
    const shown = all.filter(
      (item) => filter === "all" || (filter === "opened") === isOpened(item),
    );
    if (shown.length === 0) return null;
    return (
      <section key={id} aria-label={title} className="flex flex-col gap-4">
        <h2 className="text-xl font-bold">
          {title}
          <span className="ml-2 text-base font-medium text-[#9aa1bb]">
            {all.filter(isOpened).length} из {all.length}
          </span>
        </h2>
        <div className="grid grid-cols-3 items-start gap-x-2 gap-y-5 md:grid-cols-[repeat(auto-fill,minmax(148px,1fr))] md:gap-x-3.5 md:gap-y-6">
          {shown.map((item, index) => (
            <Tile
              // У секретной id нет — только место в разделе.
              key={item._tag === "Hidden" ? `secret-${index}` : item.id}
              item={item}
              now={now}
              onSelect={onSelect}
            />
          ))}
        </div>
      </section>
    );
  });
}

function Achievements({ items }: AchievementList) {
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<AchievementView | null>(null);
  // Список перечитывается не мгновенно: без этого «Следующая» вернула бы только что открытую.
  const [justOpened, setJustOpened] = useState<ReadonlySet<string>>(new Set());

  const sealed = items.filter(isSealed);
  const next = sealed.find(
    ({ id }) =>
      !justOpened.has(id) &&
      !(selected?._tag === "Sealed" && selected.id === id),
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          Ачивки
          <span className="ml-2.5 text-base font-medium text-[#9aa1bb]">
            {items.filter(isOpened).length} из {items.length}
          </span>
        </h1>
        <div
          role="group"
          aria-label="Какие показать"
          className="flex rounded-[14px] bg-[#13161d] p-1"
        >
          {FILTERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn(
                "rounded-[10px] px-3 py-2 text-sm font-semibold text-[#9aa1bb] transition-colors md:px-4",
                filter === id && "bg-[#262a36] text-[#eef1ff]",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-4 empty:hidden lg:flex-row">
        <NewBlock sealed={sealed} onSelect={setSelected} />
        <NearBlock near={nearest(items)} onSelect={setSelected} />
      </div>
      <div className="flex flex-col gap-9">
        <Sections items={items} filter={filter} onSelect={setSelected} />
      </div>
      <AchievementDialog
        item={selected}
        onOpened={(id) => setJustOpened((ids) => new Set(ids).add(id))}
        onNext={next === undefined ? undefined : () => setSelected(next)}
        onClose={() => setSelected(null)}
      />
    </>
  );
}

function PageSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-6">
      <Skeleton className="h-10 w-60 rounded-xl" />
      <Skeleton className="h-44 rounded-[22px]" />
      <Skeleton className="h-96 rounded-[22px]" />
    </div>
  );
}

export function AchievementsPage() {
  const result = useAtomValue(achievementsAtom);
  const refresh = useAtomRefresh(achievementsAtom);
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(result));

  const unopened = useUnopened();
  const known = useRef(unopened);
  useEffect(() => {
    if (known.current !== undefined && known.current !== unopened) refresh();
    known.current = unopened;
  }, [unopened, refresh]);

  // Не `isSuccess`: сбой при перечитывании не должен закрыть открытое окно ачивки.
  const list = Option.getOrUndefined(AsyncResult.value(result));
  if (list !== undefined) return <Achievements {...list} />;
  if (AsyncResult.isFailure(result) || stalled)
    return (
      <ServerUnreachable
        onRetry={() => {
          restartWait();
          refresh();
        }}
      />
    );
  return <PageSkeleton />;
}
