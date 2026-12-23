// Средняя колонка — `minmax(0,1fr)`, а не `1fr`: иначе она не сжимается ниже min-content
// (FilterBar), и сетка вылезает за экран.
//
// Страницы под `/app/*` рендерятся через `Outlet` и не могут передать шапку пропсом (AppShell
// рендерит предок `AppLayout`), поэтому `HeaderSlot`/`StickySlot` рисуют порталом в контейнеры
// из контекста.
import type { CurrentUserShape } from "@cg/rpc";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type * as React from "react";
import { BottomTabs } from "@/shared/shell/BottomTabs";
import { Rail } from "@/shared/shell/Rail";

type Slots = {
  readonly header: HTMLDivElement | null;
  readonly sticky: HTMLDivElement | null;
};

const SlotContext = createContext<Slots>({ header: null, sticky: null });

/** Шапка страницы над сценой запущенной игры. */
export function HeaderSlot({ children }: { children: React.ReactNode }) {
  const { header } = useContext(SlotContext);
  if (!header) return null;
  return createPortal(children, header);
}

/** Закреплённая карточка над нижней панелью на телефоне. */
export function StickySlot({ children }: { children: React.ReactNode }) {
  const { sticky } = useContext(SlotContext);
  if (!sticky) return null;
  return createPortal(children, sticky);
}

/**
 * Высота нижней панели в `--bottom-bar`: над ней встают карточки вне `AppShell`. Измеряем, а не
 * берём константу: `StickySlot` делает панель выше. На широком экране панель скрыта — 0.
 */
function useBottomBarHeight(bar: HTMLDivElement | null) {
  useLayoutEffect(() => {
    if (bar === null || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() =>
      root.style.setProperty("--bottom-bar", `${bar.offsetHeight}px`),
    );
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--bottom-bar");
    };
  }, [bar]);
}

/** `AppLayout` передаёт `user` только после проверки `meAtom`: тип гарантирует вход. */
export function AppShell(props: {
  user: CurrentUserShape;
  children: React.ReactNode;
  /** Сцена запущенной игры: одна на все разделы, поэтому при переходах не пересоздаётся. */
  stage?: React.ReactNode;
  /** Жучок у аватара; диалог рисует маршрут — `shared/` не знает о фиче отзывов. */
  onReportBug?: () => void;
  onLogoClick?: () => void;
  newAchievements?: boolean;
}) {
  const { user, children, stage, onReportBug, onLogoClick, newAchievements } =
    props;
  const [headerEl, setHeaderEl] = useState<HTMLDivElement | null>(null);
  const [stickyEl, setStickyEl] = useState<HTMLDivElement | null>(null);
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null);
  useBottomBarHeight(barEl);

  return (
    <SlotContext.Provider value={{ header: headerEl, sticky: stickyEl }}>
      <div className="min-h-dvh bg-[#0d0f14] text-[#eef1ff] md:grid md:grid-cols-[84px_minmax(0,1fr)] md:items-start md:gap-6 md:p-6">
        <div className="hidden md:sticky md:top-6 md:block">
          <Rail
            user={user}
            onReportBug={onReportBug}
            onLogoClick={onLogoClick}
            newAchievements={newAchievements}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-6 px-4 py-6 pb-28 md:px-0 md:py-0 md:pb-0">
          <div ref={setHeaderEl} className="empty:hidden" />
          {stage}
          {children}
        </div>
        <div ref={setBarEl} className="fixed inset-x-0 bottom-0 z-40 md:hidden">
          <div ref={setStickyEl} />
          <BottomTabs
            user={user}
            onReportBug={onReportBug}
            newAchievements={newAchievements}
          />
        </div>
      </div>
    </SlotContext.Provider>
  );
}
