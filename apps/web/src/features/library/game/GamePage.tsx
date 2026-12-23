// Правой колонки `AppShell` здесь нет — средняя занимает всю ширину. Без `details` остаются
// шапка, совместимость, ссылка на Steam и короткая заметка. Своя игра (`own`) —
// `OwnGamePanel` вместо медиа и описания Steam, без достижений и совместимости.
import type { EgsGameInfo } from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { BookOpen, Gamepad2 } from "lucide-react";
import { useState } from "react";
import { StickySlot } from "@/shared/shell/AppShell";
import { Panel, PanelHeader } from "@/shared/shell/Panel";
import { AboutPanel } from "@/features/library/game/AboutPanel";
import { AchievementsPanel } from "@/features/library/game/AchievementsPanel";
import {
  AfterPurchase,
  BuyButton,
  offersPurchase,
} from "@/features/library/game/BuyGame";
import { CompatPanel } from "@/features/library/game/CompatPanel";
import { FactsPanel } from "@/features/library/game/FactsPanel";
import { GameHero, HeroButton } from "@/features/library/game/GameHero";
import { KeyValueList } from "@/features/library/game/KeyValueList";
import {
  LaunchRiskDialog,
  LaunchRiskNotice,
} from "@/features/library/game/LaunchRisk";
import { MediaStrip } from "@/features/library/game/MediaStrip";
import { OwnGamePanel, Paragraphs } from "@/features/library/game/OwnGamePanel";
import { SessionsPanel } from "@/features/library/game/SessionsPanel";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { cardAction, usePlaySession } from "@/features/session";
import { useStalled } from "@/shared/lib/useStalled";
import { gameAtom } from "@/features/library/rpc";
import { resultErrorTag } from "@/shared/rpc";

function GameSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <Skeleton className="h-[180px] rounded-[18px] md:h-[280px]" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Skeleton className="h-64 rounded-[20px]" />
        <Skeleton className="h-64 rounded-[20px]" />
      </div>
    </div>
  );
}

function NotFound() {
  return (
    <div className="mx-auto mt-16 flex max-w-md flex-col items-center gap-4 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-muted">
        <Gamepad2 className="size-6" />
      </div>
      <p className="text-lg font-medium">Этой игры нет в твоей библиотеке</p>
      <Button asChild>
        <Link to="/app">К моим играм</Link>
      </Button>
    </div>
  );
}

/** Вместо медиа и описания Steam; достижений и ссылки на Steam у EGS нет. */
function EgsGamePanel({ egs }: { egs: EgsGameInfo }) {
  return (
    <Panel>
      <PanelHeader icon={<BookOpen className="size-4" />} title="Об игре" />
      <Paragraphs
        text={egs.description ?? ""}
        emptyText="Epic Games Store не дал описание этой игры"
      />
      {egs.developer !== null && (
        <KeyValueList rows={[{ label: "Разработчик", value: egs.developer }]} />
      )}
    </Panel>
  );
}

export function GamePage({ appId }: { appId: number }) {
  const atom = gameAtom(appId);
  const result = useAtomValue(atom);
  const reload = useAtomRefresh(atom);
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(result));
  const { play } = usePlaySession();
  const [confirming, setConfirming] = useState(false);
  const now = new Date();

  if (resultErrorTag(result) === "GameNotFound") return <NotFound />;
  if (AsyncResult.isFailure(result) || stalled)
    return (
      <ServerUnreachable
        onRetry={() => {
          restartWait();
          reload();
        }}
      />
    );
  if (!AsyncResult.isSuccess(result)) return <GameSkeleton />;

  const game = result.value;
  // EGS-игру, которую нельзя запустить в GameCrate, видно в библиотеке, но вместо
  // «Играть»/«Установить» — причина.
  const notRunnable = game.egs?.notRunnable ?? null;
  const playAction =
    game.inLibrary && notRunnable === null ? cardAction(game, play) : null;
  // Кнопка пропала (сессию начали в другой вкладке) — вопрос не должен всплыть сам, когда вернётся.
  if (confirming && playAction?.kind !== "play") setConfirming(false);
  const risk = notRunnable === null ? game.risk : undefined;
  const action =
    playAction?.kind === "play" && risk !== undefined
      ? { ...playAction, onPlay: () => setConfirming(true) }
      : playAction;

  const purchase = offersPurchase(game);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to={game.inLibrary ? "/app" : "/app/trending"}
          className="w-fit text-sm text-[#8a90a8] hover:text-[#eef1ff]"
        >
          {game.inLibrary ? "← Мои игры" : "← В тренде"}
        </Link>
        {/* Неопубликованную игру api отдаёт только админу. */}
        {game.own?.published === false && (
          <Badge variant="secondary">Скрыта от игроков</Badge>
        )}
      </div>
      <GameHero
        game={game}
        action={action}
        notRunnable={notRunnable}
        now={now}
      />
      {purchase && <AfterPurchase game={game} />}
      {risk !== undefined && <LaunchRiskNotice risk={risk} />}
      {risk !== undefined && playAction?.kind === "play" && (
        <LaunchRiskDialog
          risk={risk}
          open={confirming}
          onOpenChange={setConfirming}
          onLaunch={playAction.onPlay}
        />
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-6">
          {game.own !== null ? (
            <OwnGamePanel own={game.own} />
          ) : game.egs !== undefined ? (
            <EgsGamePanel egs={game.egs} />
          ) : (
            <>
              {game.details !== null && (
                <>
                  <MediaStrip details={game.details} name={game.name} />
                  <AboutPanel details={game.details} />
                </>
              )}
              {game.details === null && (
                <Panel>
                  <p className="text-sm text-[#8a90a8]">
                    Steam не дал описание этой игры
                  </p>
                </Panel>
              )}
              <AchievementsPanel achievements={game.achievements} />
            </>
          )}
        </div>
        <div className="flex flex-col gap-6">
          {game.own === null && <CompatPanel game={game} />}
          <FactsPanel game={game} />
          {game.inLibrary && <SessionsPanel game={game} now={now} />}
        </div>
      </div>
      {action !== null && (
        <StickySlot>
          <div className="px-3 pb-2">
            <HeroButton game={game} action={action} className="w-full" />
          </div>
        </StickySlot>
      )}
      {purchase && (
        <StickySlot>
          <div className="px-3 pb-2">
            <BuyButton game={game} className="w-full" />
          </div>
        </StickySlot>
      )}
      {action === null && notRunnable !== null && (
        <StickySlot>
          <p className="px-3 pb-2 text-center text-sm text-[#ffd166]">
            {notRunnable}
          </p>
        </StickySlot>
      )}
    </div>
  );
}
