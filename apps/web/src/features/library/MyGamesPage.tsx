// «Мои игры» (`/app`, спека §4.2 и 2026-10-27 §3.3–3.4) — главная страница после
// входа: заголовок со сводкой, строка поиска с кнопкой «Фильтры» (панель на десктопе,
// шторка на телефоне) и чипы,
// «Запускал недавно» (те же плитки, подпись — дата · длительность), секции сетки по
// статусу облака по 24 плитки с «Показать ещё» (сброс раскрытия — `key` секции от
// фильтров). Фильтры живут в адресе маршрута (`?status=...`), адрес с фильтром
// переживает перезагрузку страницы. Своих игр в сетке нет — они на «Из ящика»
// (`/app/crate`), здесь — только в «Запускал недавно»; игроку без Steam под «Подключите
// Steam» ссылка туда, если открытые свои игры есть.
import {
  isEgsAppId,
  isOwnAppId,
  type EpicStatus,
  type LibraryView,
} from "@cg/rpc";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { CloudOff, Gamepad2 } from "lucide-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { ActiveSessionPanel } from "@/features/library/ActiveSessionPanel";
import { AsideSlot, StickySlot } from "@/shared/shell/AppShell";
import { ConnectSteam } from "@/features/library/ConnectSteam";
import { EpicPanel } from "@/features/library/EpicPanel";
import { FilterBar } from "@/features/library/FilterBar";
import { FilterSheet } from "@/features/library/FilterSheet";
import { GameSection, SECTION_PAGE } from "@/features/library/GameSection";
import { GameTile } from "@/features/library/GameTile";
import { InstallsPanel } from "@/features/library/InstallsPanel";
import { PlanPanel, TimePanel } from "@/features/plans";
import { SteamPanel } from "@/features/library/SteamPanel";
import { SummaryStrip } from "@/features/library/SummaryStrip";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { PrivateProfile } from "@/features/library/PrivateProfile";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { authErrorMessage } from "@/features/auth";
import { currentMonth, formatRelativeDate } from "@/shared/lib/formatTime";
import { recentCaption } from "@/features/library/tileValue";
import {
  applyFilters,
  countMatching,
  type Filters,
  libraryGames,
  parseSearch,
  type Section,
  toSearch,
} from "@/features/library/libraryFilters";
import { usePlaySession } from "@/features/session";
import { usePolling } from "@/shared/lib/usePolling";
import { useStalled } from "@/shared/lib/useStalled";
import { epicStatusAtom } from "@/features/account/rpc";
import { meAtom } from "@/features/auth/rpc";
import {
  libraryAtom,
  recentAtom,
  refreshLibraryArgs,
  refreshLibraryAtom,
} from "@/features/library/rpc";
import { accountPlanAtom, timeSummaryAtom } from "@/features/plans/rpc";
import { activeSessionAtom } from "@/features/session/rpc";
import { errorTag } from "@/shared/rpc";
import { appIndexRoute } from "@/routes/app";

const SECTION_TITLES: Record<Section, string> = {
  ready: "Готовы к запуску",
  installing: "Нужна установка",
  noprofile: "Нужен вход в Steam",
  epicRelink: "Нужно переподключить Epic",
};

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
  // `activeSessionAtom` — живой поток, сам переподписывается после любого сбоя,
  // кроме `Unauthorized` (`retryStreamUnless`, `shared/lib/retryStream.ts`); перезапрос
  // нужен только здесь, в «Повторить» на `ServerUnreachable` — и для `Unauthorized`
  // (сессия истекла, пока страница была открыта), и как подстраховка для любой
  // другой `Failure`, в которой атом мог оказаться: `reloadActive` форсирует новую
  // подписку, как и `reloadLibrary`/`reloadRecent`.
  const reloadActive = useAtomRefresh(activeSessionAtom);
  const plan = useAtomValue(accountPlanAtom);
  const summary = useAtomValue(timeSummaryAtom(currentMonth(new Date())));
  const epicStatusResult = useAtomValue(epicStatusAtom);
  const refresh = useAtomSet(refreshLibraryAtom, { mode: "promiseExit" });
  const { active, activeSession, play } = usePlaySession();
  const epicStatus: EpicStatus = AsyncResult.isSuccess(epicStatusResult)
    ? epicStatusResult.value
    : { enabled: false, account: null };
  // Пока Epic синхронизирует библиотеку (`library.epic.syncing` — `epicStatusAtom`
  // здесь не перезапрашивается и не отражает ход синхронизации) — перезапрашиваем
  // библиотеку раз в 3 с, чтобы новые игры появились без ручного обновления страницы.
  const epicSyncing =
    AsyncResult.isSuccess(library) && library.value.epic?.syncing === true;
  usePolling(libraryAtom, 3000, epicSyncing);
  // Синхронизация закончилась (`syncing` true → false) — перечитываем статус Epic:
  // «синхр.» и `state` в панели берутся из него, а с клика «Обновить библиотеку» он
  // запрашивался только до начала фоновой синхронизации.
  const reloadEpicStatus = useAtomRefresh(epicStatusAtom);
  const wasEpicSyncing = useRef(epicSyncing);
  useEffect(() => {
    if (wasEpicSyncing.current && !epicSyncing) reloadEpicStatus();
    wasEpicSyncing.current = epicSyncing;
  }, [epicSyncing, reloadEpicStatus]);

  const [refreshing, setRefreshing] = useState(false);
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

  const onRefresh = async () => {
    setRefreshing(true);
    const exit = await refresh(refreshLibraryArgs);
    setRefreshing(false);
    if (Exit.isSuccess(exit)) return;
    const tag = errorTag(exit.cause);
    if (tag === "SteamUnavailable") {
      toast.warning(
        "Steam сейчас недоступен, показываем сохранённую библиотеку",
      );
    } else if (tag === "Unauthorized") {
      window.location.assign("/");
    } else {
      toast.error("Не удалось обновить библиотеку");
    }
  };

  // `search` объявлен частично опциональным типом (иначе `<Link to="/app" search={{...}}>`
  // в `Rail`/`BottomTabs` требовал бы все поля сразу) — `validateSearch` на самом деле
  // всегда возвращает их все через `parseSearch`; прогоняем через него же здесь, это no-op.
  const filters: Filters = parseSearch(search);
  // Смена фильтров пересоздаёт секции — раскрытие «Показать ещё» сбрасывается.
  const filtersKey = JSON.stringify(toSearch(filters));

  const onFiltersChange = (next: Filters) => {
    void navigate({ search: () => toSearch(next), replace: true });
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
  const hasOwnGames = allEntries.some((entry) => isOwnAppId(entry.appId));
  const steamProfile =
    AsyncResult.isSuccess(library) && library.value._tag === "Ready"
      ? library.value.steamProfile
      : false;
  const total = entries.length;
  const readyCount = entries.filter(
    (entry) => entry.cloud._tag === "Ready",
  ).length;
  const syncedAt =
    AsyncResult.isSuccess(library) && library.value._tag === "Ready"
      ? library.value.syncedAt
      : null;
  const readyLibrary =
    AsyncResult.isSuccess(library) && library.value._tag === "Ready"
      ? library.value
      : undefined;
  // Состояние Epic несут обе формы библиотеки: и при закрытом профиле Steam
  // (`Private`) игры EGS под повторной привязкой уходят в свой раздел.
  const libraryEpic = AsyncResult.isSuccess(library)
    ? library.value.epic
    : undefined;

  const hasRecent =
    filters.q.trim().length === 0 &&
    AsyncResult.isSuccess(recent) &&
    recent.value.length > 0;

  // «Запускал недавно» и секции сетки: и для обычной библиотеки, и над
  // «Подключите Steam»/заметкой о закрытом профиле (там — только недавние).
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
            />
          ))}
        </GameSection>
      )}
      {applyFilters(entries, filters, {
        steamProfile,
        epic: libraryEpic,
      }).map((group) => (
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
              dimmed={
                group.section === "noprofile" ||
                group.section === "epicRelink"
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
      <div className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-2xl font-bold text-[#eef1ff]">Мои игры</h1>
        {AsyncResult.isSuccess(library) && library.value._tag === "Ready" && (
          <span className="text-sm text-[#8a90a8]">
            {total} игр · {readyCount} готовы ·{" "}
            {syncedAt === null
              ? "ещё не обновлялась"
              : `обновлено ${formatRelativeDate(syncedAt, new Date())}`}
          </span>
        )}
      </div>

      <FilterBar
        filters={filters}
        onChange={onFiltersChange}
        onOpenSheet={() => setSheetOpen(true)}
        total={total}
        focusSearch={search.focus === "q"}
        hasEpicGames={entries.some((entry) => isEgsAppId(entry.appId))}
      />

      <FilterSheet
        open={sheetOpen}
        filters={filters}
        onApply={onFiltersChange}
        onClose={() => setSheetOpen(false)}
        countFor={(f) =>
          countMatching(entries, f, { steamProfile, epic: libraryEpic })
        }
      />

      <SummaryStrip
        user={user}
        view={readyLibrary}
        monthMinutes={
          AsyncResult.isSuccess(summary) ? summary.value.totalMinutes : 0
        }
        activeSession={activeSession ?? null}
      />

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
          {hasOwnGames && (
            <Link
              to="/app/crate"
              className="mx-auto text-sm font-medium text-brand-accent hover:text-[#eef1ff]"
            >
              Без Steam можно играть в играх «Из ящика» →
            </Link>
          )}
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

      <AsideSlot>
        <SteamPanel
          user={user}
          view={readyLibrary}
          onRefresh={() => void onRefresh()}
          refreshing={refreshing}
          onConnected={() => {
            reloadMe();
            void onRefresh();
          }}
        />
        {activeSession && (
          <ActiveSessionPanel
            session={activeSession}
            onResume={play.onResume}
          />
        )}
        <PlanPanel
          plan={AsyncResult.isSuccess(plan) ? plan.value : undefined}
        />
        <TimePanel
          summary={AsyncResult.isSuccess(summary) ? summary.value : undefined}
        />
        {activeSession && <InstallsPanel session={activeSession} />}
        <EpicPanel
          status={epicStatus}
          syncing={epicSyncing}
          entries={allEntries}
        />
      </AsideSlot>
      <StickySlot>
        {activeSession && (
          <ActiveSessionPanel
            session={activeSession}
            onResume={play.onResume}
            compact
          />
        )}
      </StickySlot>
      {/* От md до xl правой колонки нет — её панели под списком, который догружается при
          прокрутке, и до «Сессии» не докрутить (владелец, 2026-11-05). Там та же компактная
          карточка, что на телефоне, — закреплена внизу экрана; распорка не даёт ей закрыть
          последние плитки. */}
      {activeSession && (
        <>
          <div aria-hidden className="hidden h-16 md:block xl:hidden" />
          <div
            data-testid="tablet-session"
            className="fixed right-3 bottom-4 z-40 hidden w-[380px] md:block xl:hidden"
          >
            <ActiveSessionPanel
              session={activeSession}
              onResume={play.onResume}
              compact
            />
          </div>
        </>
      )}
    </>
  );
}
