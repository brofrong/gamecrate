// Кнопка «Удалить» строки игры хранилища: общая для таблиц Steam (`GamesTab.tsx`,
// `GamesTable`) и EGS (`EgsGamesTable.tsx`) — обе шлют один и тот же
// `admin.games.delete` (см. комментарий у `AdminGames.egs` в `@cg/rpc`), поэтому
// кнопка вынесена сюда, а не продублирована. `game: AdminGame` принимает и
// `AdminEgsGame` — тот содержит все поля `AdminGame` (структурная надстройка).
import type { AdminGame } from "@cg/rpc";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * `deleting` — вместо кнопки текст «Удаляется…»; активная сессия или
 * установка — кнопка неактивна с подсказкой (обёртка с `tabIndex` — у disabled
 * кнопки свои события наведения/фокуса не работают, подсказка их не поймает).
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
