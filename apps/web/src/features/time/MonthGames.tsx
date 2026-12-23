import { isEgsAppId, type TimeSummary } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { LoaderCircle, Play } from "lucide-react";
import { cardAction, usePlaySession } from "@/features/session";
import { formatMinutes } from "@/shared/lib/formatTime";
import { headerUrl } from "@/shared/lib/gameHero";
import { Artwork } from "@/shared/ui/Artwork";
import { Button } from "@/shared/ui/button";
import { Shelf } from "@/shared/ui/Shelf";

type Game = TimeSummary["byGame"][number];

function PlayButton({
  game,
  play,
}: {
  game: Game;
  play: ReturnType<typeof usePlaySession>["play"];
}) {
  // Свободен ли сервер, сводка не знает: откажет `session.start` — покажет причину сам.
  const action = cardAction({ appId: game.appId, available: true }, play);
  if (action.kind === "resume")
    return (
      <Button size="sm" onClick={action.onResume}>
        Вернуться
      </Button>
    );
  if (action.kind !== "play" || !game.playable) return null;
  return (
    <Button
      size="sm"
      variant="secondary"
      aria-label={`Играть: ${game.name}`}
      disabled={action.pending || action.disabled}
      onClick={action.onPlay}
    >
      {action.pending ? <LoaderCircle className="animate-spin" /> : <Play />}
      Играть
    </Button>
  );
}

export function MonthGames({
  games,
  totalMinutes,
}: {
  games: ReadonlyArray<Game>;
  totalMinutes: number;
}) {
  const { play } = usePlaySession();

  return (
    <Shelf title="Игры месяца" hint="Чем дольше играл, тем ближе к началу">
      {games.map((game) => {
        const percent = Math.round((game.minutes / totalMinutes) * 100);
        return (
          <li
            key={game.appId}
            className="flex w-[270px] shrink-0 snap-start flex-col gap-2.5 md:w-[300px]"
          >
            <Link
              to="/app/game/$appId"
              params={{ appId: game.appId }}
              aria-label={`Игра: ${game.name}`}
              className="group relative block aspect-[460/215] overflow-hidden rounded-[14px] bg-[#1a1d26] ring-1 ring-white/5 outline-none transition hover:ring-white/25 focus-visible:ring-2 focus-visible:ring-brand-accent"
            >
              <Artwork
                sources={[
                  isEgsAppId(game.appId) ? null : headerUrl(game.appId),
                  game.coverUrl,
                ]}
                name={game.name}
                className="transition duration-500 motion-safe:group-hover:scale-105"
              />
              <span
                aria-hidden
                className="absolute inset-x-0 bottom-0 h-1.5 bg-black/60"
              >
                <span
                  className="block h-full bg-brand-accent"
                  style={{ width: `${percent}%` }}
                />
              </span>
            </Link>
            <div className="flex min-h-8 items-center justify-between gap-3">
              <div className="flex min-w-0 flex-col">
                <h3
                  title={game.name}
                  className="truncate text-sm font-semibold text-[#eef1ff]"
                >
                  {game.name}
                </h3>
                <p className="text-sm text-[#aab0c6]">
                  {formatMinutes(game.minutes)} ·{" "}
                  {percent === 0 ? "меньше 1" : percent}% месяца
                </p>
              </div>
              <PlayButton game={game} play={play} />
            </div>
          </li>
        );
      })}
    </Shelf>
  );
}
