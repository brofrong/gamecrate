// Запуск игры с вопросом о риске — общий для страницы игры и сцены последней игры.
import type { GameView, LaunchRisk } from "@cg/rpc";
import { type ReactNode, useState } from "react";
import { LaunchRiskDialog } from "@/features/library/game/LaunchRisk";
import {
  type CardAction,
  cardAction,
  type LibraryPlay,
} from "@/features/session";

export function useGameAction(
  game: GameView | undefined,
  play: LibraryPlay,
): {
  /** `null` — игры нет в библиотеке или её нельзя запустить (`notRunnable`). */
  readonly action: CardAction | null;
  readonly notRunnable: string | null;
  readonly risk: LaunchRisk | undefined;
  readonly dialog: ReactNode;
} {
  const [confirming, setConfirming] = useState(false);
  // EGS-игру, которую нельзя запустить в GameCrate, видно в библиотеке, но вместо
  // «Играть»/«Установить» — причина.
  const notRunnable = game?.egs?.notRunnable ?? null;
  const playAction =
    game?.inLibrary && notRunnable === null ? cardAction(game, play) : null;
  // Кнопка пропала (сессию начали в другой вкладке) — вопрос не должен всплыть сам, когда вернётся.
  if (confirming && playAction?.kind !== "play") setConfirming(false);
  const risk = notRunnable === null ? game?.risk : undefined;
  if (playAction?.kind !== "play" || risk === undefined) {
    return { action: playAction, notRunnable, risk, dialog: null };
  }
  return {
    action: { ...playAction, onPlay: () => setConfirming(true) },
    notRunnable,
    risk,
    dialog: (
      <LaunchRiskDialog
        risk={risk}
        open={confirming}
        onOpenChange={setConfirming}
        onLaunch={playAction.onPlay}
      />
    ),
  };
}
