// Решение владельца: вся плитка — ссылка на страницу игры, кнопок и тега ProtonDB на ней
// нет; «Играть»/«Установить» и совместимость — только на странице игры.
// `TileGame` покрывает `LibraryEntry`, `RecentEntry` и `TrendingEntry`.
import { type CloudStatus, isEgsAppId } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { GameCover } from "@/features/library/GameCover";
import { type TileTone, tileValue } from "@/features/library/tileValue";
import { cn } from "@/shared/lib/utils";

export type TileGame = {
  readonly appId: number;
  readonly name: string;
  readonly coverUrl: string;
  readonly cloud: CloudStatus;
  readonly playtimeMinutes?: number;
  /** Игру EGS нельзя запустить в GameCrate — текст вместо значения, плитка тусклая. */
  readonly notRunnable?: string | undefined;
};

const toneClassName: Record<TileTone, string> = {
  muted: "text-[#aab0c6]",
  ok: "text-[#3ddc97]",
  warn: "text-[#ffd166]",
};

export function GameTile({
  game,
  dimmed = false,
  caption,
  badge,
}: {
  game: TileGame;
  dimmed?: boolean;
  /** Подпись секции («вчера · 1 ч 20 м», «12 играют») — заменяет значение статуса. */
  caption?: string | undefined;
  /** Идёт сессия этой игры: «Запущена», «Запускается». */
  badge?: string | undefined;
}) {
  const notRunnable = game.notRunnable;
  const effectiveDimmed = dimmed || notRunnable !== undefined;
  const value =
    notRunnable !== undefined
      ? { text: notRunnable, tone: "muted" as const, percent: null }
      : caption === undefined
        ? tileValue(game, dimmed)
        : { text: caption, tone: "muted" as const, percent: null };

  return (
    <Link
      to="/app/game/$appId"
      params={{ appId: game.appId }}
      aria-label={`Игра: ${game.name}`}
      className="group flex scroll-mt-[calc(var(--stage-dock,0px)+4.5rem)] flex-col gap-2 rounded-[14px] outline-none focus-visible:ring-2 focus-visible:ring-brand-accent"
    >
      <article
        className={cn(
          "relative aspect-[460/215] overflow-hidden rounded-[14px] bg-[#1a1d26] ring-1 ring-white/5 transition group-hover:ring-white/20",
          badge !== undefined && "ring-3 ring-brand-accent",
        )}
      >
        <GameCover game={game} dimmed={effectiveDimmed} />
        {badge !== undefined && (
          <span className="absolute right-1.5 bottom-1.5 rounded-full bg-[#070912]/90 px-2.5 py-1 text-xs font-semibold text-white">
            {badge}
          </span>
        )}
        {isEgsAppId(game.appId) && (
          <span className="absolute top-1.5 left-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm">
            Epic
          </span>
        )}
        {value.percent !== null && (
          <span
            data-testid="install-bar"
            aria-hidden
            className="absolute bottom-0 left-0 h-[3px] bg-[#ffd166]"
            style={{ width: `${value.percent}%` }}
          />
        )}
      </article>
      <div className="flex items-baseline justify-between gap-2 px-0.5">
        <h3
          className="min-w-0 truncate text-[13px] font-semibold text-[#eef1ff] transition group-hover:text-white"
          title={game.name}
        >
          {game.name}
        </h3>
        {value.text !== "" && (
          <span
            className={cn(
              "shrink-0 text-xs font-medium",
              toneClassName[value.tone],
            )}
          >
            {value.text}
          </span>
        )}
      </div>
    </Link>
  );
}
