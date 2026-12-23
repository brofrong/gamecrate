// Pointer Events, а не Touch: касания второго пальца браузер отдаёт документу первого, а
// указатели — тому, над чем палец. Захват держит стик, когда палец ушёл за его край.
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useRef,
  useState,
} from "react";
import { cn } from "@/shared/lib/utils";
import type { ControlSpec, Placement } from "./layout";
import type { VirtualPad } from "./virtualPad";

const TAP_VIBRATION_MS = 8;

/** Доля половины крестовины, с которой направление считается нажатым. */
const DPAD_THRESHOLD = 0.3;

/** Ход ручки стика в долях его радиуса. */
const KNOB_TRAVEL = 0.6;

const DPAD = { up: 12, down: 13, left: 14, right: 15 } as const;
type Direction = keyof typeof DPAD;
const directions: ReadonlyArray<Direction> = ["up", "down", "left", "right"];

/** Положение пальца от центра в долях половины размера. */
const offsetIn = (event: PointerEvent<HTMLElement>) => {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: (event.clientX - rect.left) / (rect.width / 2) - 1,
    y: (event.clientY - rect.top) / (rect.height / 2) - 1,
    radius: rect.width / 2,
  };
};

export const placementStyle = (
  spec: ControlSpec,
  { x, y, right, bottom, scale }: Placement,
  zIndex: number,
): CSSProperties => ({
  // `clamp` держит центр внутри сцены: раскладку могли настроить на экране больше этого.
  [right ? "right" : "left"]: `clamp(0px, calc(${x} * var(--u)), 100cqw)`,
  [bottom ? "bottom" : "top"]: `clamp(0px, calc(${y} * var(--u)), 100cqh)`,
  width: `calc(${spec.w * scale} * var(--u))`,
  height: `calc(${spec.h * scale} * var(--u))`,
  transform: `translate(${right ? "50%" : "-50%"}, ${bottom ? "50%" : "-50%"})`,
  fontSize: `calc(${(spec.shape === "small" ? 3.8 : spec.shape === "pill" ? 4.6 : 5.4) * scale} * var(--u))`,
  borderRadius:
    spec.shape === "pill" ? `calc(${3.4 * scale} * var(--u))` : "9999px",
  zIndex,
  ...(spec.color !== undefined ? { color: spec.color } : {}),
});

export const controlClassName =
  "pointer-events-auto absolute grid touch-none place-items-center border-[1.5px] border-white/50 bg-[rgb(8_11_26/0.42)] font-semibold text-white";

const pressedClassName =
  "border-brand-cyan bg-brand-cyan text-brand-on-accent!";

const iconPath: Partial<Record<ControlSpec["id"], string>> = {
  VIEW: "M4 4h11v11H4zM9 19h11V9",
  MENU: "M5 7h14M5 12h14M5 17h14",
};

const arrows: Record<Direction, string> = {
  up: "m45 12 7 9H38z",
  down: "m45 78 7-9H38z",
  left: "m12 45 9-7v14z",
  right: "m78 45-9-7v14z",
};

const DPAD_OUTLINE =
  "M35 3h20a5 5 0 0 1 5 5v22h22a5 5 0 0 1 5 5v20a5 5 0 0 1-5 5H60v22a5 5 0 0 1-5 5H35a5 5 0 0 1-5-5V60H8a5 5 0 0 1-5-5V35a5 5 0 0 1 5-5h22V8a5 5 0 0 1 5-5Z";

export function ControlFace({
  spec,
  held = [],
}: {
  spec: ControlSpec;
  held?: ReadonlyArray<Direction>;
}): ReactNode {
  if (spec.kind === "dpad")
    return (
      <svg aria-hidden viewBox="0 0 90 90" className="size-full">
        <path
          d={DPAD_OUTLINE}
          className="fill-[rgb(8_11_26/0.42)] stroke-white/50"
          strokeWidth={1.6}
        />
        {directions.map((direction) => (
          <path
            key={direction}
            d={arrows[direction]}
            className={
              held.includes(direction) ? "fill-brand-cyan" : "fill-white/80"
            }
          />
        ))}
      </svg>
    );
  const icon = iconPath[spec.id];
  if (icon !== undefined)
    return (
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        className="size-[46%]"
        fill="none"
        stroke="currentColor"
        strokeWidth={2.2}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={icon} />
      </svg>
    );
  return spec.name;
}

const Knob = () => (
  <span aria-hidden className="size-[46%] rounded-full bg-white/75" />
);

/** Вид без нажатий — для настройки. */
export const StaticFace = ({ spec }: { spec: ControlSpec }) =>
  spec.kind === "stick" ? <Knob /> : <ControlFace spec={spec} />;

export const shellClassName = (spec: ControlSpec) =>
  cn(controlClassName, spec.kind === "dpad" && "border-0 bg-transparent");

export function PadControl({
  spec,
  placement,
  zIndex,
  opacity,
  pad,
  onTouch,
}: {
  spec: ControlSpec;
  placement: Placement;
  zIndex: number;
  opacity: number;
  pad: VirtualPad;
  onTouch: () => void;
}) {
  const pointer = useRef<number | null>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const heldRef = useRef<ReadonlyArray<Direction>>([]);
  const [held, setHeld] = useState<ReadonlyArray<Direction>>([]);
  const [pressed, setPressed] = useState(false);

  const holdDirections = (next: ReadonlyArray<Direction>) => {
    const before = heldRef.current;
    if (next.join() === before.join()) return;
    for (const direction of directions) {
      const now = next.includes(direction);
      if (now === before.includes(direction)) continue;
      if (now) pad.press(DPAD[direction]);
      else pad.release(DPAD[direction]);
    }
    heldRef.current = next;
    setHeld(next);
  };

  const moveStick = (x: number, y: number, radius: number) => {
    const length = Math.max(1, Math.hypot(x, y));
    pad.stick(spec.id === "LS" ? "left" : "right", x / length, y / length);
    // Мимо React: палец даёт до 120 событий в секунду.
    if (knob.current !== null)
      knob.current.style.transform = `translate(${(x / length) * radius * KNOB_TRAVEL}px, ${(y / length) * radius * KNOB_TRAVEL}px)`;
  };

  const follow = (event: PointerEvent<HTMLElement>) => {
    if (spec.kind === "button") return;
    const { x, y, radius } = offsetIn(event);
    if (spec.kind === "stick") moveStick(x, y, radius);
    else
      holdDirections(
        directions.filter(
          (direction) =>
            ({ up: -y, down: y, left: -x, right: x })[direction] >
            DPAD_THRESHOLD,
        ),
      );
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    // Без этого фокус уходит из iframe и клавиши перестают доходить до игры.
    event.preventDefault();
    onTouch();
    if (pointer.current !== null) return;
    pointer.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (typeof navigator.vibrate === "function")
      navigator.vibrate(TAP_VIBRATION_MS);
    setPressed(true);
    if (spec.button !== undefined) pad.press(spec.button);
    follow(event);
  };

  const onPointerEnd = (event: PointerEvent<HTMLElement>) => {
    if (pointer.current !== event.pointerId) return;
    pointer.current = null;
    setPressed(false);
    if (spec.button !== undefined) pad.release(spec.button);
    if (spec.kind === "stick") moveStick(0, 0, 0);
    if (spec.kind === "dpad") holdDirections([]);
  };

  return (
    <div
      role="img"
      aria-label={spec.label}
      className={cn(
        shellClassName(spec),
        pressed && spec.kind === "button" && pressedClassName,
        pressed && spec.kind === "stick" && "border-brand-cyan",
      )}
      style={{
        ...placementStyle(spec, placement, zIndex),
        opacity: pressed ? Math.max(opacity / 100, 0.85) : opacity / 100,
      }}
      onPointerDown={onPointerDown}
      onPointerMove={(event) => {
        if (pointer.current === event.pointerId) follow(event);
      }}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
    >
      {spec.kind === "stick" ? (
        <span
          ref={knob}
          aria-hidden
          className={cn(
            "size-[46%] rounded-full",
            pressed ? "bg-brand-cyan" : "bg-white/75",
          )}
        />
      ) : (
        <ControlFace spec={spec} held={held} />
      )}
    </div>
  );
}
