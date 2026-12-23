// С чего играют: отчёт после минуты игры на глазах у игрока, о геймпаде — по первому нажатию.
import type { PlayedWith } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useCallback, useEffect, useRef } from "react";
import { playReportAtom } from "@/features/achievements/rpc";
import { primaryTouch } from "@/features/gamepad";
import { desktopAppInfo } from "@/shared/lib/desktop";
import { deviceId } from "./deviceId";

/** Узкая сторона экрана телефона; у планшетов больше. */
const PHONE_SIDE = 600;

const place = async (): Promise<PlayedWith> => {
  const { width, height } = window.screen;
  if (primaryTouch() && Math.min(width, height) < PHONE_SIDE) return "phone";
  return (await desktopAppInfo()) === null ? "browser" : "app";
};

const defaultTiming = { afterMs: 60_000, tickMs: 1_000, retryMs: 30_000 };

const started = (sessionId: string) => ({
  sessionId,
  seenMs: 0,
  reported: false,
  gamepad: false,
});

export const usePlayReport = (
  sessionId: string,
  playing: boolean,
  timing: typeof defaultTiming = defaultTiming,
): { readonly onGamepad: () => void } => {
  const send = useAtomSet(playReportAtom, { mode: "promiseExit" });
  const { afterMs, tickMs, retryMs } = timing;
  // «Играть снова» меняет сессию на той же странице.
  const progress = useRef(started(sessionId));
  if (progress.current.sessionId !== sessionId)
    progress.current = started(sessionId);

  const report = useCallback(
    async (kind: PlayedWith) => {
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      return Exit.isSuccess(
        await send({
          payload: { sessionId, deviceId: deviceId(), with: kind, timeZone },
        }),
      );
    },
    [send, sessionId],
  );

  useEffect(() => {
    if (!playing) return;
    const current = progress.current;
    const timer = setInterval(() => {
      if (current.reported || document.visibilityState === "hidden") return;
      current.seenMs += tickMs;
      if (current.seenMs < afterMs) return;
      current.reported = true;
      void place()
        .then(report)
        .then((sent) => {
          if (sent) return;
          current.seenMs = afterMs - retryMs;
          current.reported = false;
        });
    }, tickMs);
    return () => clearInterval(timer);
  }, [playing, report, afterMs, tickMs, retryMs]);

  const onGamepad = useCallback(() => {
    const current = progress.current;
    if (!playing || current.gamepad) return;
    current.gamepad = true;
    void report("gamepad").then((sent) => {
      current.gamepad = sent;
    });
  }, [playing, report]);

  return { onGamepad };
};
