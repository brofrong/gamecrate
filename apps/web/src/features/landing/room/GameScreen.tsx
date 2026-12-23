// Игра раскрывается из выбранной обложки на весь блок. Ролик начинаем грузить, пока посетитель
// ещё смотрит на обложки; до первого кадра виден постер.
import { useEffect, useLayoutEffect, useRef } from "react";
import { cn } from "@/shared/lib/utils";
import type { RoomGame } from "./games";

export function GameScreen({
  game,
  hd,
  open,
  load,
  playing,
  still,
  openFrom,
  onPlaying,
}: {
  game: RoomGame;
  hd: boolean;
  open: boolean;
  /** Пора грузить ролик и постер. */
  load: boolean;
  /** Блок на экране: вне его ролик стоит. */
  playing: boolean;
  still: boolean;
  /** `clip-path` обложки, из которой открываемся. */
  openFrom: () => string | undefined;
  onPlaying: () => void;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const openFromRef = useRef(openFrom);
  openFromRef.current = openFrom;

  // До отрисовки: иначе на один кадр игра мелькнёт сразу во весь блок.
  useLayoutEffect(() => {
    const from = openFromRef.current();
    if (!open || still || !from) return;
    layerRef.current?.animate?.(
      [{ clipPath: from }, { clipPath: "inset(0px 0px 0px 0px round 0px)" }],
      { duration: 1000, easing: "cubic-bezier(.7,0,.1,1)" },
    );
  }, [open, still]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !open || still) return;
    if (!playing) {
      video.pause();
      return;
    }
    // Отказ автоплея (энергосбережение) — остаётся постер.
    video.play()?.catch(() => {});
    return () => video.pause();
  }, [open, playing, still, game]);

  return (
    <div
      ref={layerRef}
      aria-hidden={!open}
      className={cn(
        "pointer-events-none absolute inset-0 bg-brand-surface",
        open
          ? "opacity-100"
          : "opacity-0 transition-opacity duration-600 motion-reduce:transition-none",
      )}
    >
      {load && (
        <video
          key={game.id}
          ref={videoRef}
          src={still ? undefined : hd ? game.videoHd : game.video}
          poster={game.poster}
          muted
          loop
          playsInline
          preload={still ? "none" : "auto"}
          onPlaying={onPlaying}
          className="block size-full object-cover"
        />
      )}
    </div>
  );
}
