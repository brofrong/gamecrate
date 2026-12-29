// Шапка Steam (у своей игры — наша `header.jpg`) → вертикальная обложка → заглушка с именем.
// Заполняет родителя (`size-full`): размер, форму и обрезку задаёт обёртка вызывающего.
import { Gamepad2 } from "lucide-react";
import { headerUrls } from "@/shared/lib/gameHero";
import { useFirstImage } from "@/shared/lib/useFirstImage";
import { cn } from "@/shared/lib/utils";

export type CoverGame = {
  readonly appId: number;
  readonly name: string;
  readonly coverUrl: string;
};

export function GameCover({
  game,
  dimmed = false,
}: {
  game: CoverGame;
  /** Нет облачного профиля у пользователя — приглушить картинку (`GameTile`). */
  dimmed?: boolean;
}) {
  const { src, onError } = useFirstImage([
    ...headerUrls(game.appId),
    game.coverUrl,
  ]);

  if (src === undefined) {
    return (
      <div
        role="img"
        aria-label={game.name}
        className="flex size-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-secondary to-card p-3 text-center"
      >
        <Gamepad2 className="size-6 text-muted-foreground" />
        <span className="line-clamp-3 text-xs font-medium">{game.name}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={game.name}
      loading="lazy"
      onError={onError}
      className={cn(
        "size-full object-cover transition duration-300 group-hover:scale-[1.03]",
        dimmed && "opacity-70 saturate-50",
      )}
    />
  );
}
