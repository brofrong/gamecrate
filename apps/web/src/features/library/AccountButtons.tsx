// Магазины игрока в шапке «Моих игр»: что с аккаунтом, видно по самой кнопке, подробности — в
// карточке под ней. Привязка Epic — на `/app/profile`.
import type { CurrentUserShape, EpicStatus, LibraryEntry } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Copy } from "lucide-react";
import { useState } from "react";
import type * as React from "react";
import { toast } from "sonner";
import {
  reportEpicFailure,
  SteamQrLogin,
  SteamQrLoginDialog,
  type SteamQrLoginComponent,
} from "@/features/account";
import { refreshEpicArgs, refreshEpicAtom } from "@/features/account/rpc";
import { epicCounts, steamCounts } from "@/features/library/libraryFilters";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { cn } from "@/shared/lib/utils";
import {
  HeaderPill,
  headerPillClassName,
  headerPillWarnClassName,
} from "@/shared/shell/HeaderPill";
import { Stat } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";

const connectClassName = cn(
  headerPillClassName,
  "bg-transparent ring-1 ring-white/20 ring-inset",
);

function StoreLabel({ name, total }: { name: string; total: number | null }) {
  return (
    <>
      <span aria-hidden className="size-2 rounded-full bg-[#3ddc97]" />
      {name}
      {total !== null && (
        <span className="font-normal text-[#9aa0b8] tabular-nums">{total}</span>
      )}
    </>
  );
}

function StoreCard({
  name,
  image = null,
  children,
  counts,
  syncedAt,
  onRefresh,
  disabled,
}: {
  name: string;
  image?: string | null;
  /** Строка под именем. */
  children?: React.ReactNode;
  counts: { readonly total: number; readonly ready: number } | null;
  syncedAt: string | null;
  onRefresh: () => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className="flex items-center gap-3">
        {image !== null ? (
          <img
            src={image}
            alt=""
            className="size-[42px] shrink-0 rounded-full object-cover"
          />
        ) : (
          <span
            aria-hidden
            className="flex size-[42px] shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand-accent via-brand-accent-2 to-brand-accent-3 font-semibold text-brand-on-accent-soft"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
        )}
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">{name}</span>
          {children}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="игр" value={counts?.total ?? "—"} />
        <Stat label="готовы" value={counts?.ready ?? "—"} />
        <Stat
          label="обновлено"
          value={
            syncedAt === null ? "—" : formatRelativeDate(syncedAt, new Date())
          }
        />
      </div>
      <Button
        type="button"
        variant="secondary"
        className="w-full"
        onClick={onRefresh}
        disabled={disabled}
      >
        Обновить библиотеку
      </Button>
      <Link
        to="/app/profile"
        className="self-center text-sm text-[#a9afc6] hover:text-white"
      >
        Управлять в профиле
      </Link>
    </>
  );
}

export function SteamButton({
  user,
  entries,
  syncedAt,
  onRefresh,
  refreshing,
  isPrivate = false,
  onConnected,
  QrLogin = SteamQrLogin,
}: {
  user: CurrentUserShape;
  /** `null` — библиотека не загружена или закрыта. */
  entries: ReadonlyArray<LibraryEntry> | null;
  syncedAt: string | null;
  onRefresh: () => void;
  refreshing: boolean;
  /** Steam не показывает список игр: «Сведения об играх» закрыты. */
  isPrivate?: boolean;
  onConnected: () => void;
  /** Только для тестов. */
  QrLogin?: SteamQrLoginComponent;
}) {
  const [open, setOpen] = useState(false);
  const { steamId } = user;

  if (steamId === null) {
    return (
      <>
        <button
          type="button"
          className={connectClassName}
          onClick={() => setOpen(true)}
        >
          Подключить Steam
        </button>
        <SteamQrLoginDialog
          open={open}
          title="Подключите Steam"
          onDone={() => {
            setOpen(false);
            onConnected();
          }}
          onClose={() => setOpen(false)}
          QrLogin={QrLogin}
        />
      </>
    );
  }

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(steamId);
      toast.success("Скопировано");
    } catch {
      toast.error("Не удалось скопировать");
    }
  };
  const counts = entries === null ? null : steamCounts(entries);

  return (
    <HeaderPill
      title="Steam"
      warn={isPrivate}
      label={
        isPrivate ? (
          "Steam: игры скрыты"
        ) : (
          <StoreLabel name="Steam" total={counts?.total ?? null} />
        )
      }
    >
      <StoreCard
        name={user.name}
        image={user.image}
        counts={counts}
        syncedAt={syncedAt}
        onRefresh={onRefresh}
        disabled={refreshing}
      >
        <span className="flex items-center gap-1.5 font-mono text-xs text-[#a9afc6]">
          {steamId}
          <button
            type="button"
            aria-label="Скопировать Steam ID"
            onClick={() => void onCopy()}
            className="hover:text-white"
          >
            <Copy className="size-3.5" />
          </button>
        </span>
      </StoreCard>
    </HeaderPill>
  );
}

export function EpicButton({
  status,
  syncing,
  entries,
}: {
  status: EpicStatus;
  /** `library.epic.syncing` — `epicStatusAtom` на `/app` не перезапрашивается. */
  syncing: boolean;
  entries: ReadonlyArray<LibraryEntry>;
}) {
  const refresh = useAtomSet(refreshEpicAtom, { mode: "promiseExit" });
  const [refreshing, setRefreshing] = useState(false);
  if (!status.enabled) return null;
  const { account } = status;

  if (account === null) {
    return (
      <Link to="/app/profile" className={connectClassName}>
        Подключить Epic
      </Link>
    );
  }
  if (account.state === "relink") {
    return (
      <Link
        to="/app/profile"
        className={cn(headerPillClassName, headerPillWarnClassName)}
      >
        Переподключить Epic
      </Link>
    );
  }

  /** При успехе `refreshEpicArgs.reactivityKeys` сами обновят статус и библиотеку. */
  const onRefresh = () => {
    setRefreshing(true);
    void refresh(refreshEpicArgs)
      .then((exit) =>
        reportEpicFailure(exit, "Не удалось обновить библиотеку Epic"),
      )
      .finally(() => setRefreshing(false));
  };
  const counts = epicCounts(entries);

  return (
    <HeaderPill
      title="Epic Games"
      label={
        syncing ? (
          "Загружаем Epic…"
        ) : (
          <StoreLabel name="Epic" total={counts.total} />
        )
      }
    >
      <StoreCard
        name={account.displayName}
        counts={counts}
        syncedAt={account.syncedAt}
        onRefresh={onRefresh}
        disabled={refreshing || syncing}
      />
    </HeaderPill>
  );
}
