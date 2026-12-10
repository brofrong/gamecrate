// Раздел «Epic Games Store» вкладки «Игры» (Task 15, план «Epic Games Store»):
// строка — пара (сервер, игра), как у `GamesTable` (Steam) — та же игра на двух
// серверах — две строки. Поверх общих полей `AdminGame` — код приложения EGS
// каталога (`appName`, `—` когда каталог его уже не знает), версия поставленной
// сборки с подсказкой об обновлении и флажок «Не запускается в GameCrate» с полем
// причины (`admin.games.setEgsBlocked`). Удаление и раскрытие требований — те же
// `onDelete`/`onToggle`, что у Steam-игр (`GamesTab.onConfirm`/`onToggleGame`):
// `admin.games.delete` и ключ `${workerId}:${appId}` общие, диапазоны appId EGS и
// Steam не пересекаются (`isEgsAppId`), второй диалог/эффект не нужен.
import {
  egsNotRunnableReason,
  type AdminEgsGame,
  type AdminGame,
} from "@cg/rpc";
import * as React from "react";
import { DeleteCell } from "@/features/admin/DeleteGameCell";
import { GameRequirementsPanel } from "@/features/admin/GameRequirementsPanel";
import { Button } from "@/shared/ui/button";
import { Switch } from "@/shared/ui/switch";
import { formatBytes } from "@/features/admin/adminFormat";
import { cn } from "@/shared/lib/utils";

const inputClass =
  "h-8 rounded-md border bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";

/** «2.0» без обновления; «1.0 → 1.1» + подсказка «есть обновление», когда версии разошлись. */
function VersionCell({ game }: { game: AdminEgsGame }) {
  const upToDate =
    game.latestVersion === null || game.latestVersion === game.installedVersion;
  if (upToDate) return <span>{game.installedVersion}</span>;
  return (
    <div className="flex flex-col">
      <span>{`${game.installedVersion} → ${game.latestVersion}`}</span>
      <span className="text-xs text-muted-foreground">есть обновление</span>
    </div>
  );
}

/**
 * Флажок «Не запускается в GameCrate» (`blockedReason !== null`) с полем причины —
 * само поле причины показывается, только когда флажок включён, «Сохранить» видна
 * всегда (снятие блокировки — выключить флажок и сохранить, отправится `null`).
 *
 * I2: флажок включён и причина пустая/из пробелов — «Сохранить» недоступна, иначе
 * расхождение «флажок включён, причина пустая» молча уходило бы как `reason: null`
 * (разблокировка при видимом «включено» — игроки снова увидят игру без причины).
 * Выключенный флажок сохраняет как раньше — `null` (разблокировка).
 * Локальное состояние синхронизируется с `game.blockedReason`: после успешного
 * сохранения вкладка перечитывает список игр (`reactivityKeys: ["admin"]`), и
 * флажок должен показывать подтверждённое сервером состояние, а не только то, что
 * админ успел понажимать.
 */
function EgsBlockCell({
  game,
  onSave,
}: {
  game: AdminEgsGame;
  onSave: (appId: number, reason: string | null) => void;
}) {
  const [checked, setChecked] = React.useState(game.blockedReason !== null);
  const [reason, setReason] = React.useState(
    game.blockedReason ?? egsNotRunnableReason,
  );
  React.useEffect(() => {
    setChecked(game.blockedReason !== null);
    setReason(game.blockedReason ?? egsNotRunnableReason);
  }, [game.blockedReason]);
  const switchId = `egs-blocked-${game.workerId}-${game.appId}`;
  const reasonId = `egs-reason-${game.workerId}-${game.appId}`;
  const trimmedReason = reason.trim();
  const canSave = !checked || trimmedReason !== "";

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <Switch id={switchId} checked={checked} onCheckedChange={setChecked} />
        <label htmlFor={switchId} className="text-sm">
          Не запускается в GameCrate
        </label>
      </div>
      {checked && (
        <div className="flex items-center gap-2">
          <label htmlFor={reasonId} className="text-xs text-muted-foreground">
            Причина блокировки
          </label>
          <input
            id={reasonId}
            value={reason}
            onChange={(event) => setReason(event.currentTarget.value)}
            className={inputClass}
          />
        </div>
      )}
      {checked && trimmedReason === "" && (
        <p className="text-xs text-destructive">
          Укажите причину — её увидят игроки
        </p>
      )}
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={!canSave}
          onClick={() =>
            onSave(game.appId, checked ? trimmedReason : null)
          }
        >
          Сохранить
        </Button>
      </div>
    </div>
  );
}

export function EgsGamesTable({
  games,
  expandedKey,
  onToggle,
  onDelete,
  onSaveBlocked,
}: {
  games: ReadonlyArray<AdminEgsGame>;
  /** Общий с `GamesTable` формат — `${workerId}:${appId}`, диапазоны appId не пересекаются. */
  expandedKey: string | null;
  onToggle: (game: AdminGame) => void;
  onDelete: (game: AdminGame) => void;
  onSaveBlocked: (appId: number, reason: string | null) => void;
}) {
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  const columns = 7;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Игра</th>
            <th className={th}>Каталог</th>
            <th className={th}>Сервер</th>
            <th className={th}>Размер</th>
            <th className={th}>Версия</th>
            <th className={th}>Не запускается в GameCrate</th>
            <th className={th} aria-label="Действия" />
          </tr>
        </thead>
        <tbody>
          {games.map((game) => {
            const key = `${game.workerId}:${game.appId}`;
            return (
              <React.Fragment key={key}>
                <tr
                  className="cursor-pointer border-t hover:bg-muted/40"
                  aria-expanded={expandedKey === key}
                  onClick={() => onToggle(game)}
                >
                  <td className={td}>
                    <div className="flex flex-col gap-0.5">
                      <span>{game.name}</span>
                      {!game.deleting && game.deleteError !== null && (
                        <span className="text-xs text-destructive">
                          {`Не удалось удалить: ${game.deleteError}`}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className={cn(td, game.appName === null && "text-muted-foreground")}>
                    {game.appName ?? "—"}
                  </td>
                  <td className={cn(td, "whitespace-nowrap")}>{game.workerId}</td>
                  <td className={cn(td, "whitespace-nowrap")}>
                    {formatBytes(game.sizeBytes)}
                  </td>
                  <td className={cn(td, "whitespace-nowrap")}>
                    <VersionCell game={game} />
                  </td>
                  <td
                    className={td}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <EgsBlockCell game={game} onSave={onSaveBlocked} />
                  </td>
                  <td
                    className={cn(td, "text-right")}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <DeleteCell game={game} onDelete={onDelete} />
                  </td>
                </tr>
                {expandedKey === key && (
                  <tr className="border-t bg-muted/30">
                    <td className={td} colSpan={columns}>
                      <GameRequirementsPanel appId={game.appId} />
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
