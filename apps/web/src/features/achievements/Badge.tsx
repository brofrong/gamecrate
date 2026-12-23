// Значок ачивки: из одного рисунка получаются и цветной вид, и закрытый силуэт (`.ach-lock` в
// `styles.css`). Рисунки — свои статичные строки, поэтому `dangerouslySetInnerHTML` безопасен.
import type { AchievementRarity } from "@cg/rpc";
import { memo, type ReactNode, useId } from "react";
import { useBrand } from "@/brands";
import { cn } from "@/shared/lib/utils";
import { useArt } from "./useArt";

/** `revealed` — распечатана только что: створки разъезжаются, рисунок выпрыгивает. */
export type BadgeState = "open" | "locked" | "secret" | "sealed" | "revealed";

const HEXAGON = "80,14 144,51 144,125 80,162 16,125 16,51";

const FRAMES: Readonly<
  Record<AchievementRarity, readonly [from: string, to: string]>
> = {
  common: ["#eef1ff", "#97a3d6"],
  rare: ["#9fe8ff", "#1f8fe0"],
  epic: ["#e0b8ff", "#7a2fe0"],
  legendary: ["#fff0a8", "#e0900e"],
};

const NO_ART = ["#3a4470", "#1b2140", ""] as const;

const trophy = (
  <path
    d="M52 58h56v26a28 28 0 0 1-56 0zM52 66H38a16 16 0 0 0 17 26M108 66h14a16 16 0 0 1-17 26M80 112v16M62 130h36"
    fill="none"
    stroke="#8b96c9"
    strokeWidth="7"
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);

const MARK_SIZE = 48;

function Shutters({ id }: { id: string }) {
  const { Logo, sealMark } = useBrand();
  const half = (side: "left" | "right"): ReactNode =>
    sealMark?.[side] ?? (
      <g clipPath={`url(#${id}-${side})`}>
        <g transform={`translate(${80 - MARK_SIZE / 2} ${88 - MARK_SIZE / 2})`}>
          <Logo iconOnly progress={1} height={MARK_SIZE} title="" />
        </g>
      </g>
    );
  return (
    <>
      <defs>
        <clipPath id={`${id}-left`}>
          <path d="M0 0h80v176H0z" />
        </clipPath>
        <clipPath id={`${id}-right`}>
          <path d="M80 0h80v176H80z" />
        </clipPath>
      </defs>
      <g className="ach-shutter-left">
        <path d="M-4 0h84v176H-4z" fill="var(--seal-left)" />
        {half("left")}
      </g>
      <g className="ach-shutter-right">
        <path d="M80 0h84v176H80z" fill="var(--seal-right)" />
        {half("right")}
      </g>
    </>
  );
}

export const Badge = memo(function Badge({
  id,
  rarity,
  state,
  className,
}: {
  /** Нет у секретной и у плашки в игре: какая ачивка — не раскрываем. */
  id?: string | undefined;
  rarity: AchievementRarity;
  state: BadgeState;
  className?: string;
}) {
  // «:» из `useId` ломает `url(#…)`.
  const uid = `ach${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const art = useArt(id);
  const [top, bottom, scene] = art?.bg ?? NO_ART;
  const [from, to] = FRAMES[rarity];
  const drawn = state !== "secret" && state !== "sealed";

  return (
    <svg
      viewBox="8 6 144 164"
      aria-hidden
      className={cn(
        "block h-auto w-full overflow-visible",
        state === "locked" && "ach-lock",
        state === "sealed" && "ach-seal",
        state === "revealed" && "ach-revealed",
        className,
      )}
    >
      <defs>
        <clipPath id={`${uid}-hex`}>
          <polygon points={HEXAGON} />
        </clipPath>
        <linearGradient id={`${uid}-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor={top} />
          <stop offset="1" stopColor={bottom} />
        </linearGradient>
        <linearGradient id={`${uid}-frame`} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#${uid}-hex)`}>
        {drawn && (
          <>
            <g className="ach-scene">
              <rect width="160" height="176" fill={`url(#${uid}-sky)`} />
              <g dangerouslySetInnerHTML={{ __html: scene }} />
            </g>
            <g className="ach-object">
              {art === undefined ? (
                trophy
              ) : (
                <g
                  transform="translate(31 38) scale(.98)"
                  dangerouslySetInnerHTML={{ __html: art.o }}
                />
              )}
            </g>
          </>
        )}
        {state === "secret" && (
          <>
            <rect width="160" height="176" fill="#171b26" />
            <text
              x="80"
              y="108"
              textAnchor="middle"
              fontSize="58"
              fontWeight="800"
              fill="#5b6482"
            >
              ?
            </text>
          </>
        )}
        {(state === "sealed" || state === "revealed") && <Shutters id={uid} />}
      </g>
      <polygon
        points={HEXAGON}
        fill="none"
        stroke={
          state === "locked" || state === "secret"
            ? "#3a4157"
            : `url(#${uid}-frame)`
        }
        strokeWidth="7"
        strokeLinejoin="round"
      />
    </svg>
  );
});
