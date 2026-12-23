// Игры нет в библиотеке: покупка в Steam вместо запуска и обновление библиотеки после неё.
import type { GameView } from "@cg/rpc";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { ArrowUpRight, LoaderCircle } from "lucide-react";
import { useWanted } from "@/features/achievements";
import { meAtom } from "@/features/auth/rpc";
import { useRefreshLibrary } from "@/features/library/useRefreshLibrary";
import { storeUrl } from "@/shared/lib/gameHero";
import { Button } from "@/shared/ui/button";

/**
 * Игре, которая скорее всего не заработает, кнопку покупки не даём; ссылка на Steam остаётся
 * в «Об игре».
 */
export const offersPurchase = (game: GameView): boolean =>
  !game.inLibrary &&
  game.own === null &&
  game.egs === undefined &&
  game.risk === undefined;

export function BuyButton({
  game,
  className,
}: {
  game: GameView;
  className?: string;
}) {
  const wanted = useWanted();
  const price = game.store?.price ?? null;
  return (
    <Button asChild size="lg" className={className}>
      <a
        href={storeUrl(game.appId)}
        target="_blank"
        rel="noreferrer"
        onClick={price?._tag === "Paid" ? () => wanted(game.appId) : undefined}
      >
        {price === null
          ? "Открыть в Steam"
          : price._tag === "Free"
            ? "Забрать бесплатно в Steam"
            : `Купить в Steam за ${price.text}`}
        <ArrowUpRight />
      </a>
    </Button>
  );
}

export function AfterPurchase({ game }: { game: GameView }) {
  const me = useAtomValue(meAtom);
  const { refreshing, refresh } = useRefreshLibrary();
  const linked = AsyncResult.isSuccess(me) && me.value.steamId !== null;
  // Бесплатную игру Steam Web API отдаёт в библиотеке, только когда в неё уже играли.
  const free = game.store?.price?._tag === "Free";

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-white/10 bg-white/5 px-4 py-3 text-sm text-[#cfd3e6]">
      <p>
        {!linked
          ? "Этой игры у тебя нет. Подключи Steam, чтобы играть здесь в свои игры."
          : free
            ? "Этой игры у тебя нет. Бесплатная игра появится здесь после первого запуска в Steam."
            : "Этой игры у тебя нет. Купи её в Steam и обнови библиотеку, чтобы играть здесь."}
      </p>
      {linked ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          {refreshing && <LoaderCircle className="animate-spin" />}
          Обновить библиотеку
        </Button>
      ) : (
        <Button asChild variant="secondary" size="sm">
          <Link to="/app/profile">Подключить Steam</Link>
        </Button>
      )}
    </div>
  );
}
