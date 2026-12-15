// Правая колонка на `xl` — `sticky` с прокруткой внутри себя; на планшете она под контентом
// и не закрепляется. Средняя колонка — `minmax(0,1fr)`, а не `1fr`: иначе она не сжимается
// ниже min-content (FilterBar), и сетка вылезает за экран на 1280 px.
//
// Страницы под `/app/*` рендерятся через `Outlet` и не могут передать `aside`/`sticky`
// пропсами (AppShell рендерит предок `AppLayout`), поэтому `AsideSlot`/`StickySlot` рисуют
// порталом в контейнеры из контекста. Пропсы тоже работают (`appShell.test.tsx`).
// `wide` — без правой колонки: владелец не хотел пустого места справа на странице игры.
import type { CurrentUserShape } from "@cg/rpc";
import { createContext, useContext, useState } from "react";
import { createPortal } from "react-dom";
import type * as React from "react";
import { BottomTabs } from "@/shared/shell/BottomTabs";
import { Rail } from "@/shared/shell/Rail";
import { cn } from "@/shared/lib/utils";

type Slots = {
  readonly aside: HTMLDivElement | null;
  readonly sticky: HTMLDivElement | null;
};

const SlotContext = createContext<Slots>({ aside: null, sticky: null });

/** Содержимое собирает страница, не AppShell. */
export function AsideSlot({ children }: { children: React.ReactNode }) {
  const { aside } = useContext(SlotContext);
  if (!aside) return null;
  return createPortal(children, aside);
}

/** Закреплённая карточка над нижней панелью на телефоне. */
export function StickySlot({ children }: { children: React.ReactNode }) {
  const { sticky } = useContext(SlotContext);
  if (!sticky) return null;
  return createPortal(children, sticky);
}

/** `AppLayout` передаёт `user` только после проверки `meAtom`: тип гарантирует вход. */
export function AppShell(props: {
  user: CurrentUserShape;
  children: React.ReactNode;
  aside?: React.ReactNode;
  sticky?: React.ReactNode;
  wide?: boolean;
  /** Жучок у аватара; диалог рисует маршрут — `shared/` не знает о фиче отзывов. */
  onReportBug?: () => void;
}) {
  const { user, children, aside, sticky, wide = false, onReportBug } = props;
  const [asideEl, setAsideEl] = useState<HTMLDivElement | null>(null);
  const [stickyEl, setStickyEl] = useState<HTMLDivElement | null>(null);

  return (
    <SlotContext.Provider value={{ aside: asideEl, sticky: stickyEl }}>
      <div
        className={cn(
          "min-h-dvh bg-[#0d0f14] text-[#eef1ff] md:grid md:grid-cols-[84px_minmax(0,1fr)] md:items-start md:gap-6 md:p-6",
          wide
            ? "xl:grid-cols-[84px_minmax(0,1fr)]"
            : "xl:grid-cols-[84px_minmax(0,1fr)_330px]",
        )}
      >
        <div className="hidden md:sticky md:top-6 md:block">
          <Rail user={user} onReportBug={onReportBug} />
        </div>
        <div className="flex min-w-0 flex-col gap-6 px-4 py-6 pb-28 md:px-0 md:py-0 md:pb-0">
          {children}
        </div>
        {!wide && (
          <div
            ref={setAsideEl}
            className="hidden md:col-start-2 md:flex md:flex-col md:gap-4 xl:sticky xl:top-6 xl:col-start-3 xl:max-h-[calc(100dvh-3rem)] xl:overflow-y-auto"
          >
            {aside}
          </div>
        )}
        <div className="fixed inset-x-0 bottom-0 z-40 md:hidden">
          <div ref={setStickyEl}>{sticky}</div>
          <BottomTabs user={user} onReportBug={onReportBug} />
        </div>
      </div>
    </SlotContext.Provider>
  );
}
