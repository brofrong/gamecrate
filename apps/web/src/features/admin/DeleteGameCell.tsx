// Общая для таблиц Steam, EGS и общей библиотеки. `AdminEgsGame` подходит как
// `game: AdminGame` — структурно содержит все его поля.
import type { AdminGame, AdminSharedVersion } from "@cg/rpc";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

/**
 * `deleting` — текст «Удаляется…» вместо кнопки; при `reason` кнопка неактивна.
 * Подсказку ловит обёртка с `tabIndex`: disabled-кнопка не получает событий наведения
 * и фокуса.
 */
function DeleteButtonCell({
  deleting,
  reason,
  onClick,
}: {
  deleting: boolean;
  reason: string | null;
  onClick: () => void;
}) {
  if (deleting) {
    return <span className="text-sm text-muted-foreground">Удаляется…</span>;
  }

  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={reason !== null}
      className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive dark:border-destructive/50"
      onClick={onClick}
    >
      Удалить
    </Button>
  );

  if (reason === null) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className="inline-block">
          {button}
        </span>
      </TooltipTrigger>
      <TooltipContent>{reason}</TooltipContent>
    </Tooltip>
  );
}

export function DeleteCell({
  game,
  onDelete,
}: {
  game: AdminGame;
  onDelete: (game: AdminGame) => void;
}) {
  return (
    <DeleteButtonCell
      deleting={game.deleting}
      reason={
        game.activeSessions > 0
          ? "Сейчас играют"
          : game.installing
            ? "Ставится"
            : null
      }
      onClick={() => onDelete(game)}
    />
  );
}

/** Ждущие сессии видит только api (`inUse`), здесь — лишь идущие. */
export function DeleteVersionCell({
  version,
  onDelete,
}: {
  version: AdminSharedVersion;
  onDelete: (version: AdminSharedVersion) => void;
}) {
  return (
    <DeleteButtonCell
      deleting={version.deleting}
      reason={version.activeSessions > 0 ? "Сейчас играют" : null}
      onClick={() => onDelete(version)}
    />
  );
}
