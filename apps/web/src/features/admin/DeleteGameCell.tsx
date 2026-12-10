// Общая для таблиц Steam и EGS: обе шлют `admin.games.delete`. `AdminEgsGame` подходит
// как `game: AdminGame` — структурно содержит все его поля.
import type { AdminGame } from "@cg/rpc";
import { Button } from "@/shared/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/shared/ui/tooltip";

/**
 * `deleting` — текст «Удаляется…» вместо кнопки; при активной сессии или установке
 * кнопка неактивна. Подсказку ловит обёртка с `tabIndex`: disabled-кнопка не получает
 * событий наведения и фокуса.
 */
export function DeleteCell({
  game,
  onDelete,
}: {
  game: AdminGame;
  onDelete: (game: AdminGame) => void;
}) {
  if (game.deleting) {
    return <span className="text-sm text-muted-foreground">Удаляется…</span>;
  }

  const reason =
    game.activeSessions > 0
      ? "Сейчас играют"
      : game.installing
        ? "Ставится"
        : null;

  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={reason !== null}
      className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive dark:border-destructive/50"
      onClick={() => onDelete(game)}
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
