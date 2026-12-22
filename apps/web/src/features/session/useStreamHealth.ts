// Замеры стрима идут всё время, пока он на экране, а не только при включённой «Отладке»: по ним
// админ разбирает жалобу на лаги уже после сессии.
import {
  type GameFrames,
  MAX_STREAM_POINTS,
  STREAM_POINT_SECONDS,
  type StreamPoint,
} from "@cg/rpc";
import { useEffect, useRef, useState } from "react";
import { type LagCause, lagCauses } from "@/shared/lib/lag";
import { readSelkiesStats, type SelkiesBridge } from "./selkiesBridge";
import { createHealthWindow, type StreamMeasures } from "./streamHealth";

const TICK_MS = 1_000;
/** Кадры игры старше — агент их больше не присылает. */
const GAME_FRESH_MS = 3 * STREAM_POINT_SECONDS * 1000;

/** Ответ — последние кадры игры (`null` — нет); `undefined` — не дошло, точки уйдут ещё раз. */
export type ReportStream = (
  points: ReadonlyArray<StreamPoint>,
) => Promise<GameFrames | null | undefined>;

const sameCauses = (
  a: ReadonlyArray<LagCause> | null,
  b: ReadonlyArray<LagCause> | null,
) =>
  a === null || b === null
    ? a === b
    : a.length === b.length && a.every(({ text }, i) => text === b[i]?.text);

/** Причины лага прямо сейчас; пусто — лагов нет, `null` — замеров ещё нет. */
export function useStreamHealth(
  bridge: SelkiesBridge,
  frameGeneration: number,
  active: boolean,
  report?: ReportStream,
): ReadonlyArray<LagCause> | null {
  const [causes, setCauses] = useState<ReadonlyArray<LagCause> | null>(null);
  const reportRef = useRef(report);
  reportRef.current = report;

  useEffect(() => {
    bridge.setStatsOpen(active);
  }, [bridge, active]);

  useEffect(() => {
    if (!active) return;
    const health = createHealthWindow();
    let pending: Array<{ at: number; measures: StreamMeasures }> = [];
    let game: { at: number; frames: GameFrames } | null = null;
    let sending = false;
    let ticks = 0;

    const send = async (now: number) => {
      const batch = pending;
      const send = reportRef.current;
      if (sending || batch.length === 0 || send === undefined) return;
      sending = true;
      const answer = await send(
        batch.map(({ at, measures }) => ({
          ageMs: Math.round(now - at),
          ...measures,
        })),
      ).catch(() => undefined);
      sending = false;
      if (answer === undefined) return;
      pending = pending.filter((point) => !batch.includes(point));
      game = answer === null ? null : { at: now, frames: answer };
    };

    const tick = () => {
      // Скрытой вкладке браузер сам перестаёт показывать кадры — это не лаг.
      if (document.hidden) return;
      const now = performance.now();
      const sample = readSelkiesStats(bridge.frameWindow());
      if (sample !== null) health.add(now, sample);
      const measures = health.recent(now);
      const frames =
        game !== null && now - game.at < GAME_FRESH_MS ? game.frames : null;
      const next = measures === null ? null : lagCauses(measures, frames);
      // Прежний объект — без перерисовки плеера каждую секунду.
      setCauses((previous) => (sameCauses(previous, next) ? previous : next));
      if (++ticks % STREAM_POINT_SECONDS !== 0) return;
      if (measures !== null)
        pending = [...pending, { at: now, measures }].slice(-MAX_STREAM_POINTS);
      void send(now);
    };

    const timer = setInterval(tick, TICK_MS);
    return () => {
      clearInterval(timer);
      setCauses(null);
    };
    // `frameGeneration` в зависимостях: у нового документа стрима счётчики Selkies с нуля.
  }, [bridge, frameGeneration, active]);

  return active ? causes : null;
}
