// Кнопки двигаются по черновику, а сохраняется раскладка по отпусканию: запись в `localStorage`
// на каждое движение пальца тормозила бы телефон.
import { type PointerEvent, type RefObject, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Slider } from "@/shared/ui/slider";
import { ToggleGroup, ToggleGroupItem } from "@/shared/ui/toggle-group";
import {
  type ControlId,
  controls,
  type Layout,
  moveTo,
  OPACITY_PERCENT,
  resize,
  SCALE_PERCENT,
  setOff,
  setOpacity,
} from "./layout";
import { placementStyle, shellClassName, StaticFace } from "./PadControl";
import type { ScreenGamepadController } from "./useScreenGamepad";

/** Дрожание пальца при тапе — не перенос. */
const DRAG_START_PX = 4;

type Drag = {
  readonly id: ControlId;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  /** Палец взял кнопку не за центр. */
  readonly grabX: number;
  readonly grabY: number;
  moved: boolean;
};

export type EditorState = {
  readonly layout: Layout;
  readonly selected: ControlId | null;
  select(id: ControlId | null): void;
  /** Показать, не сохраняя. */
  preview(next: Layout): void;
  commit(next: Layout): void;
};

export function useEditorState(gamepad: ScreenGamepadController): EditorState {
  const [draft, setDraft] = useState<Layout | null>(null);
  const [selected, select] = useState<ControlId | null>(null);
  return {
    layout: draft ?? gamepad.layout,
    selected,
    select,
    preview: setDraft,
    commit(next) {
      setDraft(null);
      gamepad.change(next);
    },
  };
}

export function EditableControls({
  state,
  stageRef,
}: {
  state: EditorState;
  stageRef: RefObject<HTMLElement | null>;
}) {
  const drag = useRef<Drag | null>(null);
  /** Последний показанный черновик: отпускание приходит раньше, чем React его нарисует. */
  const latest = useRef<Layout | null>(null);
  const { layout } = state;

  const start = (id: ControlId, event: PointerEvent<HTMLElement>) => {
    event.preventDefault();
    if (drag.current !== null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture(event.pointerId);
    latest.current = null;
    drag.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - rect.left - rect.width / 2,
      grabY: event.clientY - rect.top - rect.height / 2,
      moved: false,
    };
    state.select(id);
  };

  const dragged = (event: PointerEvent<HTMLElement>): Layout | null => {
    const now = drag.current;
    const stage = stageRef.current?.getBoundingClientRect();
    if (now?.pointerId !== event.pointerId || stage === undefined) return null;
    now.moved ||=
      Math.hypot(event.clientX - now.startX, event.clientY - now.startY) >
      DRAG_START_PX;
    if (!now.moved) return null;
    return moveTo(
      layout,
      now.id,
      {
        left: event.clientX - now.grabX - stage.left,
        top: event.clientY - now.grabY - stage.top,
      },
      stage,
    );
  };

  const move = (event: PointerEvent<HTMLElement>) => {
    const next = dragged(event);
    if (next === null) return;
    latest.current = next;
    state.preview(next);
  };

  const end = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (latest.current !== null) state.commit(latest.current);
    drag.current = null;
  };

  return controls.map((spec) => {
    const placement = layout.controls[spec.id];
    if (placement.off) return null;
    return (
      <div
        key={spec.id}
        role="img"
        aria-label={spec.label}
        className={cn(
          shellClassName(spec),
          "cursor-grab outline-offset-4",
          state.selected === spec.id
            ? "outline-2 outline-brand-cyan"
            : "outline-1 outline-white/40 outline-dashed",
        )}
        style={{
          ...placementStyle(spec, placement, layout.order.indexOf(spec.id)),
          opacity: layout.opacity / 100,
        }}
        onPointerDown={(event) => start(spec.id, event)}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <StaticFace spec={spec} />
      </div>
    );
  });
}

const buttonClassName = "h-7 px-2 text-xs";

export function EditorPanel({
  gamepad,
  state,
}: {
  gamepad: ScreenGamepadController;
  state: EditorState;
}) {
  const { layout, selected } = state;
  const removed = controls.filter((spec) => layout.controls[spec.id].off);
  const game = gamepad.scope === "game";
  const scale =
    selected === null ? 100 : Math.round(layout.controls[selected].scale * 100);

  return (
    <div
      role="dialog"
      aria-label="Настройка экранного геймпада"
      className="absolute top-3 left-1/2 z-40 grid max-h-[calc(100%-1.5rem)] w-[min(344px,calc(100%-1.5rem))] -translate-x-1/2 touch-pan-y gap-2 overflow-y-auto rounded-xl border border-white/15 bg-brand-card/95 p-2.5 text-xs text-brand-text shadow-lg"
    >
      <div className="flex items-center gap-1.5">
        {gamepad.gameKey !== "guest" && (
          <ToggleGroup
            type="single"
            aria-label="Какую раскладку меняем"
            value={gamepad.scope}
            onValueChange={(value) => {
              if (value !== "all" && value !== "game") return;
              state.select(null);
              gamepad.setScope(value);
            }}
          >
            <ToggleGroupItem value="all" className={buttonClassName}>
              Все игры
            </ToggleGroupItem>
            <ToggleGroupItem value="game" className={buttonClassName}>
              Эта игра
            </ToggleGroupItem>
          </ToggleGroup>
        )}
        <Button
          variant="secondary"
          size="sm"
          className={cn(buttonClassName, "ml-auto")}
          disabled={game && !gamepad.own}
          onClick={() => {
            state.select(null);
            gamepad.reset();
          }}
        >
          {game ? "Как у всех" : "Сбросить"}
        </Button>
        <Button size="sm" className={buttonClassName} onClick={gamepad.done}>
          Готово
        </Button>
      </div>
      {!game && gamepad.own && (
        <p className="text-brand-muted">У этой игры своя раскладка</p>
      )}
      <div className="flex items-center gap-2">
        <span>Размер</span>
        <Slider
          className="min-w-0 flex-1"
          thumbLabel="Размер"
          {...SCALE_PERCENT}
          disabled={selected === null}
          value={[scale]}
          onValueChange={([value]) => {
            if (selected !== null && value !== undefined)
              state.preview(resize(layout, selected, value));
          }}
          onValueCommit={([value]) => {
            if (selected !== null && value !== undefined)
              state.commit(resize(layout, selected, value));
          }}
        />
        <span>Видимость</span>
        <Slider
          className="min-w-0 flex-1"
          thumbLabel="Видимость"
          {...OPACITY_PERCENT}
          value={[layout.opacity]}
          onValueChange={([value]) => {
            if (value !== undefined) state.preview(setOpacity(layout, value));
          }}
          onValueCommit={([value]) => {
            if (value !== undefined) state.commit(setOpacity(layout, value));
          }}
        />
        <Button
          variant="secondary"
          size="sm"
          className={buttonClassName}
          disabled={selected === null}
          onClick={() => {
            if (selected === null) return;
            state.select(null);
            state.commit(setOff(layout, selected, true));
          }}
        >
          Убрать
        </Button>
      </div>
      {removed.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-brand-muted">Вернуть:</span>
          {removed.map((spec) => (
            <Button
              key={spec.id}
              variant="secondary"
              size="sm"
              className={buttonClassName}
              aria-label={`Вернуть ${spec.label}`}
              onClick={() => {
                state.select(spec.id);
                state.commit(setOff(layout, spec.id, false));
              }}
            >
              {spec.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
