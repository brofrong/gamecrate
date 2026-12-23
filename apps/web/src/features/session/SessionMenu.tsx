// Правки применяются сразу через `onChange`, ползунок — по отпусканию; разрешение только
// сохраняется и применится со следующего запуска. Шаг обхода меню ведёт `SessionControls`.
import type { DebugMode, StreamSettings } from "@cg/rpc";
import { GraduationCap, LogOut } from "lucide-react";
import { useId } from "react";
import { Button } from "@/shared/ui/button";
import { Switch } from "@/shared/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/shared/ui/toggle-group";
import { cn } from "@/shared/lib/utils";
import { SharePanel, type ShareController } from "@/features/share";
import { type PlayedClock, PlayedTime } from "./PlayedTime";
import {
  noQualityLimits,
  pick,
  QualityControls,
  type QualityLimits,
} from "./QualityControls";
import type { WindowsController } from "./useSessionWindows";
import { WindowsPanel } from "./WindowsPanel";

/** Есть только на сенсорном экране. */
export type GamepadMenu = {
  readonly on: boolean;
  /** Настраивать можно только горизонтально. */
  readonly landscape: boolean;
  readonly toggle: () => void;
  readonly edit: () => void;
};

const debugModes: ReadonlyArray<{ value: DebugMode; label: string }> = [
  { value: "off", label: "Выкл" },
  { value: "short", label: "Коротко" },
  { value: "detailed", label: "Подробно" },
];

type TourSection = "quality" | "keyboard" | "mouse" | "end";

/** «Отладку» в обходе не объясняем. */
export const menuTour: ReadonlyArray<{ section: TourSection; text: string }> = [
  {
    section: "quality",
    text: "«Авто» подстраивается под сеть. Выключи, чтобы самому задать битрейт и разрешение.",
  },
  {
    section: "keyboard",
    text: "Пишешь в чат по-русски — включи. Для игры лучше выключить.",
  },
  {
    section: "mouse",
    text: "Камера не крутится — Ctrl+Shift+клик по игре захватит мышь.",
  },
  { section: "end", text: "Игра закроется, сохранения останутся." },
];

/** «Дальше» берёт фокус, чтобы обход проходился без мыши. */
function TourCallout({
  step,
  onStep,
  onDone,
}: {
  step: number;
  onStep: (next: number | null) => void;
  onDone: (() => void) | undefined;
}) {
  const last = step === menuTour.length - 1;
  return (
    <div
      data-testid="menu-tour"
      aria-live="polite"
      className="grid gap-2 rounded-md border border-brand-cyan/40 bg-brand-cyan/10 p-2.5 text-xs text-brand-text"
    >
      <p>{menuTour[step]?.text}</p>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground tabular-nums">
          {step + 1} из {menuTour.length}
        </span>
        <div className="flex items-center gap-1">
          {!last && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={() => onStep(null)}
            >
              Пропустить
            </Button>
          )}
          <Button
            size="sm"
            className="h-7 px-3"
            // biome-ignore lint/a11y/noAutofocus: шаг сменился — фокус на следующей кнопке обхода.
            autoFocus
            onClick={() => {
              onStep(last ? null : step + 1);
              if (last) onDone?.();
            }}
          >
            {last ? "Понятно" : "Дальше"}
          </Button>
        </div>
      </div>
    </div>
  );
}

const sectionTitle =
  "text-xs font-medium tracking-wide text-muted-foreground uppercase";
const note = "text-xs text-muted-foreground";
const key =
  "rounded border border-border px-1 font-mono text-[11px] text-foreground";

export function SessionMenu({
  gameName,
  played,
  settings,
  onChange,
  onEndGame,
  limits = noQualityLimits,
  tourStep = null,
  onTourStep = () => {},
  onTourDone,
  onTutorial,
  share,
  windows,
  gamepad,
}: {
  gameName: string;
  played: PlayedClock;
  settings: StreamSettings;
  onChange: (patch: Partial<StreamSettings>) => void;
  /** Подтверждение показывает вызывающий. */
  onEndGame: () => void;
  /** Потолок качества тарифа; план не загрузился — без ограничения (`noQualityLimits`). */
  limits?: QualityLimits;
  /** Шаг обхода (индекс в `menuTour`) или `null` — обхода нет. */
  tourStep?: number | null;
  /** Следующий шаг; `null` — обход закончен («Пропустить», «Понятно»). */
  onTourStep?: (next: number | null) => void;
  /** Дошли до «Понятно». */
  onTourDone?: (() => void) | undefined;
  /** «Пройти обучение ещё раз»; нет — кнопки нет. */
  onTutorial?: () => void;
  /** «Поделиться»; нет (или представление ещё не пришло) — раздела нет. */
  share?: ShareController;
  /** «Окна»; нет — раздела нет. */
  windows?: WindowsController;
  /** «Экранный геймпад»; нет — раздела нет. */
  gamepad?: GamepadMenu;
}) {
  const ids = useId();
  const debugOptions = debugModes.map((mode) => mode.value);
  const touring =
    tourStep === null ? null : (menuTour[tourStep]?.section ?? null);
  const spot = (
    section: TourSection | "debug" | "share" | "windows" | "gamepad",
  ) =>
    touring === null
      ? undefined
      : touring === section
        ? "relative"
        : "opacity-40 transition-opacity";
  const tourRing = (section: TourSection) =>
    touring === section && (
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-2 rounded-lg ring-2 ring-brand-cyan"
      />
    );
  const callout = (section: TourSection) =>
    touring === section &&
    tourStep !== null && (
      <TourCallout
        key={tourStep}
        step={tourStep}
        onStep={onTourStep}
        onDone={onTourDone}
      />
    );

  return (
    // `grid-cols-1` — колонка шириной панели (`minmax(0, 1fr)`): у неявной колонки ширина не
    // меньше самого длинного текста, и длинное название игры распирало всё меню.
    <div className="grid grid-cols-1 gap-5 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate font-medium" title={gameName}>
          {gameName}
        </span>
        <PlayedTime
          played={played}
          className="shrink-0 font-mono text-muted-foreground"
        />
      </div>
      {windows !== undefined && (
        <section
          className={cn("grid grid-cols-1 gap-2", spot("windows"))}
          aria-labelledby={`${ids}-windows`}
        >
          <h3 id={`${ids}-windows`} className={sectionTitle}>
            Окна
          </h3>
          <WindowsPanel windows={windows} />
        </section>
      )}
      {gamepad !== undefined && (
        <section
          className={cn("grid gap-3", spot("gamepad"))}
          aria-labelledby={`${ids}-gamepad`}
        >
          <h3 id={`${ids}-gamepad`} className={sectionTitle}>
            Экранный геймпад
          </h3>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${ids}-gamepad-on`}>Показывать</label>
            <Switch
              id={`${ids}-gamepad-on`}
              checked={gamepad.on}
              onCheckedChange={gamepad.toggle}
            />
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!gamepad.landscape}
            onClick={gamepad.edit}
          >
            Настроить кнопки
          </Button>
          {!gamepad.landscape && (
            <p className={note}>Поверните телефон, чтобы настроить.</p>
          )}
        </section>
      )}
      <section
        className={cn("grid gap-3", spot("quality"))}
        aria-labelledby={`${ids}-quality`}
      >
        {tourRing("quality")}
        <h3 id={`${ids}-quality`} className={sectionTitle}>
          Качество
        </h3>
        <QualityControls
          settings={settings}
          onChange={onChange}
          limits={limits}
        />
        {callout("quality")}
      </section>

      <section
        className={cn("grid gap-3", spot("debug"))}
        aria-labelledby={`${ids}-debug`}
      >
        <h3 id={`${ids}-debug`} className={sectionTitle}>
          Отладка
        </h3>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          className="w-full"
          aria-labelledby={`${ids}-debug`}
          value={settings.debug}
          onValueChange={(value) => {
            const debug = pick(debugOptions, value);
            if (debug !== undefined) onChange({ debug });
          }}
        >
          {debugModes.map((mode) => (
            <ToggleGroupItem key={mode.value} value={mode.value}>
              {mode.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </section>

      {/* Раскладка: по умолчанию клавиши уходят по месту (`physicalKeys.ts`), чтобы игры понимали
          WASD на русской раскладке; включённый переключатель — символы своей раскладки. */}
      <section
        className={cn("grid gap-2", spot("keyboard"))}
        aria-labelledby={`${ids}-keyboard`}
      >
        {tourRing("keyboard")}
        <h3 id={`${ids}-keyboard`} className={sectionTitle}>
          Клавиатура
        </h3>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${ids}-layout`}>Печатать на своей раскладке</label>
          <Switch
            id={`${ids}-layout`}
            checked={settings.localLayout}
            onCheckedChange={(localLayout) => onChange({ localLayout })}
          />
        </div>
        <p className={note}>
          Для чатов на русском. Выключено — клавиши работают как на английской
          раскладке, и игры понимают их на любой.
        </p>
        {callout("keyboard")}
      </section>

      {/* В окне мышь захватывается только сочетанием Selkies, в полном экране — кликом. */}
      <section
        className={cn("grid gap-2", spot("mouse"))}
        aria-labelledby={`${ids}-mouse`}
      >
        {tourRing("mouse")}
        <h3 id={`${ids}-mouse`} className={sectionTitle}>
          Мышь
        </h3>
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${ids}-cursor`}>Курсор рисует браузер</label>
          <Switch
            id={`${ids}-cursor`}
            checked={settings.browserCursor}
            onCheckedChange={(browserCursor) => onChange({ browserCursor })}
          />
        </div>
        <p className={note}>
          В полном экране курсор не отстаёт от руки. Уходит на соседний монитор
          — выключите, и его нарисует игра.
        </p>
        <p className={note}>
          Камера в игре не крутится? <kbd className={key}>Ctrl+Shift+клик</kbd>{" "}
          по игре захватит мышь, <kbd className={key}>Esc</kbd> отпустит.{" "}
          {settings.browserCursor
            ? "Выйти из полного экрана — удержать "
            : "В полном экране хватит клика, выйти — удержать "}
          <kbd className={key}>Esc</kbd>.
        </p>
        {callout("mouse")}
      </section>

      {share !== undefined && share.view !== null && (
        <section
          className={cn("grid gap-3", spot("share"))}
          aria-labelledby={`${ids}-share`}
        >
          <h3 id={`${ids}-share`} className={sectionTitle}>
            Поделиться
          </h3>
          <SharePanel share={share} />
        </section>
      )}

      <div className={cn("grid gap-3", spot("end"))}>
        {tourRing("end")}
        <Button variant="secondary" className="w-full" onClick={onEndGame}>
          <LogOut />
          Закончить игру
        </Button>
        {callout("end")}
      </div>
      {onTutorial !== undefined && touring === null && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full text-muted-foreground"
          onClick={onTutorial}
        >
          <GraduationCap />
          Пройти обучение ещё раз
        </Button>
      )}
    </div>
  );
}
