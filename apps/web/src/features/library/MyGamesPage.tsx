// Фильтры живут в адресе маршрута и переживают перезагрузку. Своих игр в сетке нет: они только
// в «Запускал недавно» у тех, кто в них играл.
import {
  isEgsAppId,
  isTerminalSessionState,
  type EpicStatus,
  type LibraryView,
} from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { CloudOff, Gamepad2 } from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { HeaderSlot } from "@/shared/shell/AppShell";
import { EpicButton, SteamButton } from "@/features/library/AccountButtons";
import { ConnectSteam } from "@/features/library/ConnectSteam";
import { FilterBar } from "@/features/library/FilterBar";
import { FilterSheet } from "@/features/library/FilterSheet";
import { GameSection, SECTION_PAGE } from "@/features/library/GameSection";
import { GameTile } from "@/features/library/GameTile";
import { PlanButton } from "@/features/plans";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { PrivateProfile } from "@/features/library/PrivateProfile";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { authErrorMessage } from "@/features/auth";
import { recentCaption } from "@/features/library/tileValue";
import {
  applyFilters,
  countMatching,
  DEFAULT_FILTERS,
  dropUnknownCollection,
  type Filters,
  libraryGames,
  parseSearch,
  type Section,
  toSearch,
} from "@/features/library/libraryFilters";
import { sessionBadge } from "@/features/session";
import { pluralize } from "@/shared/lib/plural";
import { usePolling } from "@/shared/lib/usePolling";
import { useStalled } from "@/shared/lib/useStalled";
import { epicStatusAtom } from "@/features/account/rpc";
import { meAtom } from "@/features/auth/rpc";
import { libraryAtom, recentAtom } from "@/features/library/rpc";
import { useRefreshLibrary } from "@/features/library/useRefreshLibrary";
import { accountPlanAtom } from "@/features/plans/rpc";
import { activeSessionAtom } from "@/features/session/rpc";
import { appIndexRoute } from "@/routes/app";

/** Зазор между строкой поиска и началом списка после смены фильтра. */
const LIST_GAP = 16;

const SECTION_TITLES: Record<Section, string> = {
  ready: "Готовы к запуску",
  installing: "Нужна установка",
  noprofile: "Нужен вход в Steam",
  epicRelink: "Нужно переподключить Epic",
};

const libraryCollections = (view: LibraryView) =>
  view._tag === "Ready" ? view.collections : undefined;

/** Пока `library.list` не ответил — заглушка в форме секции сетки, не пустой экран. */
function LibrarySkeleton() {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      {Array.from({ length: 8 }, (_, i) => (
        <div key={`skeleton-${i}`} className="flex flex-col gap-2">
          <Skeleton className="aspect-[460/215] rounded-[14px]" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

/** Пустая библиотека: Steam недоступен (ещё не было синхронизации) или игр пока нет. */
function EmptyNotice({
  view,
  onRefresh,
  refreshing,
}: {
  view: LibraryView & { _tag: "Ready" };
  onRefresh: () => void;
  refreshing: boolean;
}) {
  if (view.syncedAt === null) {
    return (
      <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-muted">
          <CloudOff className="size-6" />
        </div>
        <p className="text-lg font-medium">
          Steam сейчас недоступен. Попробуйте обновить позже.
        </p>
        <Button onClick={onRefresh} disabled={refreshing}>
          Обновить
        </Button>
      </div>
    );
  }
  return (
    <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-muted">
        <Gamepad2 className="size-6" />
      </div>
      <p className="text-lg font-medium">В библиотеке пока нет игр</p>
      <p className="text-sm text-muted-foreground">
        Купленные в Steam игры появятся здесь после обновления.
      </p>
    </div>
  );
}

export function MyGamesPage() {
  const search = appIndexRoute.useSearch();
  const navigate = appIndexRoute.useNavigate();

  const me = useAtomValue(meAtom);
  const reloadMe = useAtomRefresh(meAtom);
  const library = useAtomValue(libraryAtom);
  const reloadLibrary = useAtomRefresh(libraryAtom);
  const recent = useAtomValue(recentAtom);
  const reloadRecent = useAtomRefresh(recentAtom);
  // `activeSessionAtom` — живой поток, сам переподписывается после любого сбоя, кроме
  // `Unauthorized` (`retryStreamUnless`, `shared/lib/retryStream.ts`). Ручной перезапрос —
  // только в «Повторить»: для истёкшей сессии и как подстраховка от любой другой `Failure`.
  const reloadActive = useAtomRefresh(activeSessionAtom);
  const plan = useAtomValue(accountPlanAtom);
  const epicStatusResult = useAtomValue(epicStatusAtom);
  const { refreshing, refresh: onRefresh } = useRefreshLibrary();
  const active = useAtomValue(activeSessionAtom);
  const session = AsyncResult.isSuccess(active) ? active.value : null;
  const badgeFor = (appId: number) =>
    session?.appId === appId && !isTerminalSessionState(session.state)
      ? sessionBadge(session)
      : undefined;
  const epicStatus: EpicStatus = AsyncResult.isSuccess(epicStatusResult)
    ? epicStatusResult.value
    : { enabled: false, account: null };
  // Пока идёт синхронизация Epic, опрашиваем библиотеку, чтобы новые игры появились сами:
  // `epicStatusAtom` здесь не перезапрашивается и хода синхронизации не отражает.
  const epicSyncing =
    AsyncResult.isSuccess(library) && library.value.epic?.syncing === true;
  usePolling(libraryAtom, 3000, epicSyncing);
  // На `syncing` true → false перечитываем статус Epic: «синхр.» и `state` панели берутся из
  // него, а по клику «Обновить библиотеку» он запрашивался до начала фоновой синхронизации.
  const reloadEpicStatus = useAtomRefresh(epicStatusAtom);
  const wasEpicSyncing = useRef(epicSyncing);
  useEffect(() => {
    if (wasEpicSyncing.current && !epicSyncing) reloadEpicStatus();
    wasEpicSyncing.current = epicSyncing;
  }, [epicSyncing, reloadEpicStatus]);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [stalled, restartWait] = useStalled(
    AsyncResult.isInitial(library) ||
      AsyncResult.isInitial(recent) ||
      AsyncResult.isInitial(active),
  );

  // Тост об ошибке привязки Steam (`?error=`) показываем один раз, на монтаж.
  useEffect(() => {
    if (search.error !== undefined) toast.error(authErrorMessage(search.error));
    // eslint-disable-next-line react/exhaustive-deps
  }, []);

  // Тип `search` частично опционален, иначе `<Link to="/app" search>` требовал бы все поля.
  // `validateSearch` и так возвращает все поля через `parseSearch`, повтор здесь — no-op.
  const parsed: Filters = parseSearch(search);
  // Пока библиотека не пришла, `id` из адреса не проверить — оставляем как есть.
  const filters = AsyncResult.isSuccess(library)
    ? dropUnknownCollection(parsed, libraryCollections(library.value) ?? [])
    : parsed;
  // Смена фильтров пересоздаёт секции — раскрытие «Показать ещё» сбрасывается.
  const filtersKey = JSON.stringify(toSearch(filters));

  const dockRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const onFiltersChange = (next: Filters) => {
    // Список уехал под строку поиска — новый показываем с начала. Роутер сам вернул бы к верху
    // страницы (`resetScroll`), и сцена разворачивалась бы на каждую букву поиска.
    const dock = dockRef.current?.getBoundingClientRect().bottom ?? 0;
    const list = listRef.current?.getBoundingClientRect().top ?? dock;
    if (list < dock)
      window.scrollBy({ top: list - dock - LIST_GAP, behavior: "instant" });
    void navigate({
      search: () => toSearch(next),
      replace: true,
      resetScroll: false,
    });
  };

  const user = AsyncResult.isSuccess(me) ? me.value : undefined;
  if (user === undefined) return null;

  const unreachable =
    AsyncResult.isFailure(library) ||
    AsyncResult.isFailure(recent) ||
    AsyncResult.isFailure(active) ||
    stalled;

  const allEntries = AsyncResult.isSuccess(library)
    ? library.value.entries
    : [];
  const entries = libraryGames(allEntries);
  const steamProfile =
    AsyncResult.isSuccess(library) && library.value._tag === "Ready"
      ? library.value.steamProfile
      : false;
  const total = entries.length;
  const hasEpicGames = entries.some((entry) => isEgsAppId(entry.appId));
  const readyCount = entries.filter(
    (entry) => entry.cloud._tag === "Ready",
  ).length;
  const readyLibrary =
    AsyncResult.isSuccess(library) && library.value._tag === "Ready"
      ? library.value
      : undefined;
  // Состояние Epic несут обе формы библиотеки: и при закрытом профиле Steam
  // (`Private`) игры EGS под повторной привязкой уходят в свой раздел.
  const libraryEpic = AsyncResult.isSuccess(library)
    ? library.value.epic
    : undefined;

  // Подсказка «появятся» уместна только там, где игры Steam видны.
  const collections =
    readyLibrary === undefined || user.steamId === null
      ? []
      : readyLibrary.collections;
  const groups = applyFilters(entries, filters, {
    steamProfile,
    epic: libraryEpic,
    collections,
  });

  const hasRecent =
    filters.q.trim().length === 0 &&
    filters.collection === "" &&
    AsyncResult.isSuccess(recent) &&
    recent.value.length > 0;

  // Над «Подключите Steam» и заметкой о закрытом профиле — только недавние.
  const grid = (
    <>
      {hasRecent && AsyncResult.isSuccess(recent) && (
        <GameSection
          title="Запускал недавно"
          count={recent.value.length}
          scroll
          action={
            <Link
              to="/app/time"
              className="text-sm font-medium text-[#8a90a8] hover:text-[#eef1ff]"
            >
              все сессии →
            </Link>
          }
        >
          {recent.value.map((entry) => (
            <GameTile
              key={entry.appId}
              game={entry}
              caption={recentCaption(entry, new Date())}
              badge={badgeFor(entry.appId)}
            />
          ))}
        </GameSection>
      )}
      {groups.length === 0 && entries.length > 0 && (
        <div className="mt-10 flex flex-col items-center gap-3 text-center">
          <p className="text-[15px] text-[#cfd3e6]">
            По этим условиям игр не нашлось
          </p>
          <Button
            variant="outline"
            onClick={() => onFiltersChange(DEFAULT_FILTERS)}
          >
            Показать все игры
          </Button>
        </div>
      )}
      {groups.map((group) => (
        <GameSection
          key={`${group.section}:${filtersKey}`}
          title={SECTION_TITLES[group.section]}
          count={group.entries.length}
          limit={SECTION_PAGE}
        >
          {group.entries.map((entry) => (
            <GameTile
              key={entry.appId}
              game={entry}
              badge={badgeFor(entry.appId)}
              dimmed={
                group.section === "noprofile" || group.section === "epicRelink"
              }
              caption={
                group.section === "epicRelink"
                  ? "нужна повторная привязка"
                  : undefined
              }
            />
          ))}
        </GameSection>
      ))}
    </>
  );

  return (
    <>
      <HeaderSlot>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
          <h1 className="text-2xl font-bold text-[#eef1ff] md:text-3xl">
            Мои игры
          </h1>
          {readyLibrary !== undefined && (
            <span className="text-sm text-[#a9afc6]">
              {total} {pluralize(total, "игра", "игры", "игр")}, {readyCount}{" "}
              {pluralize(readyCount, "готова", "готовы", "готовы")}
            </span>
          )}
          {/* Отрицательные поля — чтобы ряд на телефоне прокручивался от края до края. */}
          <div className="-mx-4 flex w-[calc(100%+2rem)] gap-2 overflow-x-auto px-4 py-0.5 [scrollbar-width:none] md:mx-0 md:ml-auto md:w-auto md:overflow-visible md:p-0">
            <SteamButton
              user={user}
              entries={readyLibrary?.entries ?? null}
              syncedAt={readyLibrary?.syncedAt ?? null}
              onRefresh={() => void onRefresh()}
              refreshing={refreshing}
              isPrivate={
                AsyncResult.isSuccess(library) &&
                library.value._tag === "Private"
              }
              onConnected={() => {
                reloadMe();
                void onRefresh();
              }}
            />
            <EpicButton
              status={epicStatus}
              syncing={epicSyncing}
              entries={allEntries}
            />
            <PlanButton
              plan={AsyncResult.isSuccess(plan) ? plan.value : undefined}
            />
          </div>
        </div>
      </HeaderSlot>

      <FilterBar
        dockRef={dockRef}
        filters={filters}
        onChange={onFiltersChange}
        onOpenSheet={() => setSheetOpen(true)}
        total={total}
        focusSearch={search.focus === "q"}
        hasEpicGames={hasEpicGames}
        collections={collections}
      />

      <FilterSheet
        open={sheetOpen}
        filters={filters}
        storeVisible={hasEpicGames || filters.store !== "all"}
        collections={collections}
        onApply={onFiltersChange}
        onClose={() => setSheetOpen(false)}
        countFor={(f) =>
          countMatching(entries, f, {
            steamProfile,
            epic: libraryEpic,
            collections,
          })
        }
      />

      <div
        ref={listRef}
        className="flex min-h-[var(--stage-list-min,0px)] flex-col gap-6"
      >
        {unreachable ? (
          <ServerUnreachable
            onRetry={() => {
              restartWait();
              reloadLibrary();
              reloadRecent();
              reloadActive();
            }}
          />
        ) : user.steamId === null ? (
          <>
            {(hasRecent || entries.length > 0) && grid}
            <ConnectSteam
              epicEnabled={epicStatus.enabled}
              onDone={() => {
                reloadMe();
                void onRefresh();
              }}
            />
          </>
        ) : !AsyncResult.isSuccess(library) ? (
          <LibrarySkeleton />
        ) : library.value._tag === "Private" ? (
          <>
            {(hasRecent || entries.length > 0) && grid}
            <PrivateProfile
              onRefresh={() => void onRefresh()}
              refreshing={refreshing}
            />
          </>
        ) : entries.length === 0 && !hasRecent ? (
          <EmptyNotice
            view={library.value}
            onRefresh={() => void onRefresh()}
            refreshing={refreshing}
          />
        ) : (
          grid
        )}
      </div>
    </>
  );
}
