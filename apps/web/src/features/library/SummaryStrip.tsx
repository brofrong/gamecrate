// Замена правой колонки на телефоне. Рисуется сразу после `me`, ещё до библиотеки: ссылка
// на подключение Steam должна быть видна сразу. Поэтому `view` опционален, и счётчики
// показываются только при `_tag === "Ready"`; считаются только игры Steam. Подключение по QR
// живёт на `/profile`, поэтому плитка — ссылка туда.
import type { CurrentUserShape, LibraryView, SessionView } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import type * as React from "react";
import {
  currentMonth,
  formatMinutes,
  formatMonth,
} from "@/shared/lib/formatTime";
import { steamCounts } from "@/features/library/libraryFilters";
import { gameInstallPercent } from "@/features/session";

function Tile({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-11 flex-1 items-center justify-center rounded-full bg-[#13161d] px-3 text-center text-sm font-medium text-[#cfd3e6]">
      {children}
    </div>
  );
}

export function SummaryStrip({
  user,
  view,
  monthMinutes,
  activeSession,
}: {
  user: CurrentUserShape;
  view: LibraryView | undefined;
  monthMinutes: number;
  activeSession?: SessionView | null;
}) {
  const { total, ready } = steamCounts(
    view?._tag === "Ready" ? view.entries : [],
  );
  const month = formatMonth(currentMonth(new Date()));
  const installPercent =
    activeSession?.state === "installing"
      ? gameInstallPercent(activeSession)
      : null;

  return (
    <div className="flex gap-2 md:hidden">
      {user.steamId === null ? (
        <Link to="/profile" className="flex-1">
          <Tile>Подключить Steam</Tile>
        </Link>
      ) : (
        <Link to="/profile" className="flex-1">
          <Tile>
            Steam · {total} игр · {ready} готовы
          </Tile>
        </Link>
      )}
      <Link to="/app/time" className="flex-1">
        <Tile>
          {month} · {formatMinutes(monthMinutes)}
        </Tile>
      </Link>
      {activeSession?.state === "installing" && (
        <Tile>
          Установка{installPercent !== null ? ` · ${installPercent} %` : ""}
        </Tile>
      )}
    </div>
  );
}
