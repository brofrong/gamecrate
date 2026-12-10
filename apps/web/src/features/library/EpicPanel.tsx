// Панель «Epic Games» в правой колонке `/app`, по образцу `SteamPanel`. Магазин EGS
// выключен — панели нет. Не привязан или нужна переподключка — заголовок с кнопкой
// на `/profile`. Привязан — ник Epic (аватара Epic не отдаёт — кружок с буквой), три
// числа («игр»/«готовы»/«синхр.») и кнопка «Обновить библиотеку» (`epic.refresh`).
import type { EpicStatus, LibraryEntry } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Panel, PanelHeader, Stat } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";
import { reportEpicFailure } from "@/features/account";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { epicCounts } from "@/features/library/libraryFilters";
import { refreshEpicArgs, refreshEpicAtom } from "@/features/account/rpc";

export function EpicPanel({
  status,
  syncing,
  entries,
}: {
  status: EpicStatus;
  /** `library.epic.syncing` — `epicStatusAtom` на `/app` не перезапрашивается. */
  syncing: boolean;
  /** Все записи библиотеки; числа считаются только по играм EGS. */
  entries: ReadonlyArray<LibraryEntry>;
}) {
  const refresh = useAtomSet(refreshEpicAtom, { mode: "promiseExit" });
  const [refreshing, setRefreshing] = useState(false);
  if (!status.enabled) return null;
  const account = status.account;
  const linked = account !== null && account.state === "ok";

  /** При успехе `refreshEpicArgs.reactivityKeys` сами обновят статус и библиотеку. */
  const onRefresh = () => {
    setRefreshing(true);
    void refresh(refreshEpicArgs)
      .then((exit) =>
        reportEpicFailure(exit, "Не удалось обновить библиотеку Epic"),
      )
      .finally(() => setRefreshing(false));
  };

  return (
    <Panel>
      <PanelHeader
        icon="EP"
        title="Epic Games"
        pill={
          account === null ? (
            <Button asChild size="sm" variant="outline">
              <Link to="/profile">Подключить Epic Games</Link>
            </Button>
          ) : account.state === "relink" ? (
            <Button asChild size="sm" variant="outline">
              <Link to="/profile">Переподключить</Link>
            </Button>
          ) : syncing ? (
            <span className="rounded-xl bg-white/5 px-2.5 py-1 text-xs font-medium text-[#8a90a8]">
              Загружаем библиотеку Epic…
            </span>
          ) : (
            <span className="flex items-center gap-1.5 rounded-xl bg-[#3ddc97]/10 px-2.5 py-1 text-xs font-medium text-[#3ddc97]">
              <span
                aria-hidden
                className="size-1.5 rounded-full bg-[#3ddc97]"
              />
              Привязан
            </span>
          )
        }
      />

      {linked && (
        <EpicAccount
          displayName={account.displayName}
          syncedAt={account.syncedAt}
          entries={entries}
          onRefresh={onRefresh}
          disabled={refreshing || syncing}
        />
      )}
    </Panel>
  );
}

function EpicAccount({
  displayName,
  syncedAt,
  entries,
  onRefresh,
  disabled,
}: {
  displayName: string;
  syncedAt: string | null;
  entries: ReadonlyArray<LibraryEntry>;
  onRefresh: () => void;
  disabled: boolean;
}) {
  const { total, ready } = epicCounts(entries);
  const stats = [
    { label: "игр", value: total },
    { label: "готовы", value: ready },
    {
      label: "синхр.",
      value: syncedAt === null ? "—" : formatRelativeDate(syncedAt, new Date()),
    },
  ];

  return (
    <>
      <div className="flex items-center gap-3">
        <div
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-accent via-brand-accent-2 to-brand-accent-3 text-sm font-semibold text-brand-on-accent-soft"
        >
          {displayName.slice(0, 1).toUpperCase()}
        </div>
        <span className="min-w-0 truncate text-sm font-semibold text-[#eef1ff]">
          {displayName}
        </span>
      </div>

      <div className="grid grid-cols-3 gap-2 border-t border-white/10 pt-3 text-center">
        {stats.map((stat) => (
          <Stat key={stat.label} {...stat} />
        ))}
      </div>

      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={onRefresh}
        disabled={disabled}
      >
        Обновить библиотеку
      </Button>
    </>
  );
}
