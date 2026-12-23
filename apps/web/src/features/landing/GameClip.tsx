import { useRef } from "react";
import { usePlayWhenVisible } from "@/shared/lib/usePlayWhenVisible";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import type { RoomGame } from "./room/games";

export function GameClip({
  game,
  active = true,
}: {
  game: RoomGame;
  active?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduced = usePrefersReducedMotion();
  usePlayWhenVisible(ref, active);
  return (
    <video
      ref={ref}
      src={reduced ? undefined : game.video}
      poster={game.poster}
      muted
      loop
      playsInline
      preload="none"
      aria-hidden="true"
      className="block size-full object-cover"
    />
  );
}
