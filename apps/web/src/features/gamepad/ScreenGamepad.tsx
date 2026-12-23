import { Gamepad2, Maximize, X } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import {
  EditableControls,
  EditorPanel,
  type EditorState,
  useEditorState,
} from "./GamepadEditor";
import { controls, MAX_UNIT_PX } from "./layout";
import { PadControl } from "./PadControl";
import { createTouchForwarder } from "./touchForward";
import type { ScreenGamepadController } from "./useScreenGamepad";

const PORTRAIT_HINT_MS = 6_000;

const chipClassName =
  "pointer-events-auto flex items-center gap-2 rounded-lg border border-brand-cyan/40 bg-black/80 px-3 py-1.5 text-sm text-brand-text shadow-lg";

const unitStyle = {
  "--u": `min(1cqh, ${MAX_UNIT_PX}px)`,
} as CSSProperties;

/**
 * Слой накрывает игру целиком: иначе палец на игре забирает себе и касания кнопок, и Selkies
 * видит жест двумя пальцами.
 */
function PlayingControls({
  gamepad,
  frameRef,
}: {
  gamepad: ScreenGamepadController;
  frameRef: RefObject<HTMLIFrameElement | null>;
}) {
  const [forward] = useState(() =>
    createTouchForwarder(() => frameRef.current),
  );
  // Мышь на том же устройстве: слой становится сквозным, пока не коснулись кнопки.
  const [mouse, setMouse] = useState(false);
  useEffect(() => () => forward.cancel(), [forward]);
  const { layout, pad } = gamepad;

  const isMouse = (event: PointerEvent) => event.pointerType === "mouse";

  return (
    <>
      <div
        data-testid="gamepad-touch-layer"
        className="absolute inset-0 touch-none"
        style={{ pointerEvents: mouse ? "none" : "auto" }}
        onPointerEnter={(event) => {
          if (isMouse(event)) setMouse(true);
        }}
        onPointerDown={(event) => {
          event.preventDefault();
          if (isMouse(event)) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          forward.down(event);
        }}
        onPointerMove={(event) => {
          if (isMouse(event)) setMouse(true);
          else forward.move(event);
        }}
        onPointerUp={(event) => forward.up(event)}
        onPointerCancel={() => forward.cancel()}
      />
      {controls.map((spec) => {
        const placement = layout.controls[spec.id];
        if (placement.off) return null;
        return (
          <PadControl
            key={spec.id}
            spec={spec}
            placement={placement}
            zIndex={layout.order.indexOf(spec.id) + 1}
            opacity={layout.opacity}
            pad={pad}
            onTouch={() => setMouse(false)}
          />
        );
      })}
    </>
  );
}

function PortraitHint({ onFullscreen }: { onFullscreen?: () => void }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), PORTRAIT_HINT_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-30 flex justify-center px-3">
      <div className={chipClassName}>
        <span>Поверните телефон — появится геймпад</span>
        {onFullscreen !== undefined && (
          <Button
            variant="secondary"
            size="icon"
            className="size-7"
            aria-label="На весь экран"
            onClick={onFullscreen}
          >
            <Maximize />
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="-mr-1.5 size-7"
          aria-label="Скрыть подсказку"
          onClick={() => setShown(false)}
        >
          <X />
        </Button>
      </div>
    </div>
  );
}

function Editor({ gamepad }: { gamepad: ScreenGamepadController }) {
  const state: EditorState = useEditorState(gamepad);
  const stageRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <Stage stageRef={stageRef}>
        {/* Мимо кнопки — ничего: ни снятия выбора, ни клика по игре. */}
        <div className="pointer-events-auto absolute inset-0 touch-none bg-black/25" />
        <EditableControls state={state} stageRef={stageRef} />
      </Stage>
      <EditorPanel gamepad={gamepad} state={state} />
    </>
  );
}

function Stage({
  stageRef,
  children,
}: {
  stageRef?: RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}) {
  return (
    <div
      ref={stageRef}
      data-testid="gamepad-stage"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none [-webkit-touch-callout:none] [container-type:size]"
      style={unitStyle}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}

export function ScreenGamepad({
  gamepad,
  frameRef,
  panelsBelow = false,
  onFullscreen,
}: {
  gamepad: ScreenGamepadController;
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** Под игрой панели: про поворот говорят они, а уведомление не ложится на их кнопки. */
  panelsBelow?: boolean;
  /** Нет — браузер не умеет разворачивать страницу. */
  onFullscreen?: () => void;
}) {
  if (!gamepad.available) return null;
  return (
    <>
      {gamepad.visible && (
        <Stage>
          <PlayingControls gamepad={gamepad} frameRef={frameRef} />
        </Stage>
      )}
      {gamepad.editing && <Editor gamepad={gamepad} />}
      {gamepad.on && !gamepad.landscape && !panelsBelow && (
        <PortraitHint
          {...(onFullscreen !== undefined ? { onFullscreen } : {})}
        />
      )}
      {gamepad.notice !== null && (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3",
            panelsBelow ? "top-3" : "bottom-6",
          )}
        >
          <p role="status" className={chipClassName}>
            {gamepad.notice}
          </p>
        </div>
      )}
    </>
  );
}

export function GamepadToggle({
  gamepad,
  onToggled,
  className,
}: {
  gamepad: ScreenGamepadController;
  onToggled: () => void;
  className?: string;
}) {
  return (
    <Button
      variant="secondary"
      size="icon"
      aria-label={gamepad.on ? "Скрыть геймпад" : "Показать геймпад"}
      className={className}
      onClick={() => {
        gamepad.toggle();
        onToggled();
      }}
    >
      <Gamepad2 className={gamepad.on ? "text-brand-cyan" : undefined} />
    </Button>
  );
}
