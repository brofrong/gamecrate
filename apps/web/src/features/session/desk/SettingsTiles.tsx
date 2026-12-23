import type { DebugMode, StreamSettings } from "@cg/rpc";
import {
  Activity,
  ChevronLeft,
  Gamepad2,
  Gauge,
  GraduationCap,
  Languages,
  type LucideIcon,
  MousePointer2,
  MousePointerClick,
} from "lucide-react";
import { useState } from "react";
import type { ScreenGamepadController } from "@/features/gamepad";
import { cn } from "@/shared/lib/utils";
import { QualityControls, type QualityLimits } from "../QualityControls";

const tile =
  "flex cursor-pointer rounded-xl bg-white/5 p-3 text-left transition-colors hover:bg-white/10";

function Tile({
  icon: Icon,
  title,
  value,
  hint,
  pressed,
  compact = false,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  value: string;
  hint: string;
  pressed: boolean;
  compact?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      title={hint}
      onClick={onClick}
      className={cn(
        tile,
        "flex-col justify-between",
        compact ? "h-16 rounded-lg p-2" : "h-[88px]",
        pressed
          ? "bg-brand-cyan/15 text-brand-cyan hover:bg-brand-cyan/20"
          : "text-brand-muted",
      )}
    >
      <Icon aria-hidden className={compact ? "size-4" : "size-[19px]"} />
      <span
        className={cn(
          "leading-tight",
          compact ? "text-[11px]" : "text-[12.5px]",
        )}
      >
        <strong
          className={cn(
            "block font-semibold text-brand-text",
            compact ? "text-[11.5px]" : "text-[13px]",
          )}
        >
          {title}
        </strong>
        {value}
      </span>
    </button>
  );
}

/** На телефоне графики закрывают всю игру, поэтому есть и короткий вид. */
const nextDebug: Record<DebugMode, DebugMode> = {
  off: "short",
  short: "detailed",
  detailed: "off",
};
const debugText: Record<DebugMode, string> = {
  off: "выключены",
  short: "коротко",
  detailed: "подробно",
};

export function SettingsTiles({
  look = "mouse",
  settings,
  onChange,
  limits,
  gamepad,
  onTutorial,
}: {
  /** `mouse` — компьютер; остальные — телефон: без плиток про мышь. */
  look?: "mouse" | "portrait" | "landscape";
  settings: StreamSettings;
  onChange: (patch: Partial<StreamSettings>) => void;
  limits: QualityLimits;
  /** Нет — экран не сенсорный. */
  gamepad?: ScreenGamepadController | undefined;
  /** «Пройти обучение ещё раз»; только для `mouse`. Нет — кнопки нет. */
  onTutorial?: (() => void) | undefined;
}) {
  const [quality, setQuality] = useState(false);

  if (quality) {
    return (
      <div className="grid gap-3 rounded-xl bg-white/5 p-3.5 text-sm">
        <button
          type="button"
          onClick={() => setQuality(false)}
          className="-ml-1 flex cursor-pointer items-center gap-1 font-semibold"
        >
          <ChevronLeft aria-hidden className="size-[18px]" />
          Качество
        </button>
        <QualityControls
          settings={settings}
          onChange={onChange}
          limits={limits}
        />
      </div>
    );
  }

  const layoutTile = (compact: boolean) => (
    <Tile
      icon={Languages}
      title="Раскладка"
      value={settings.localLayout ? "своя" : compact ? "англ." : "английская"}
      hint="Своя нужна для чатов на русском. С английской игры понимают клавиши на любой раскладке"
      pressed={settings.localLayout}
      compact={compact}
      onClick={() => onChange({ localLayout: !settings.localLayout })}
    />
  );

  if (look !== "mouse") {
    const compact = look === "landscape";
    const shown = compact ? "показан" : "при повороте";
    return (
      <div
        className={cn(
          "grid",
          compact ? "auto-cols-fr grid-flow-col gap-1.5" : "grid-cols-2 gap-2",
        )}
      >
        <Tile
          icon={Gauge}
          title="Качество"
          value={
            settings.quality === "auto"
              ? compact
                ? "авто"
                : "авто, под вашу сеть"
              : settings.resolution
          }
          hint="Битрейт и разрешение"
          pressed={false}
          compact={compact}
          onClick={() => setQuality(true)}
        />
        {gamepad !== undefined && (
          <Tile
            icon={Gamepad2}
            title="Геймпад"
            value={gamepad.on ? shown : "скрыт"}
            hint="Кнопки поверх игры, когда телефон лежит горизонтально"
            pressed={gamepad.on}
            compact={compact}
            onClick={gamepad.toggle}
          />
        )}
        {layoutTile(compact)}
        <Tile
          icon={Activity}
          title="Графики"
          value={
            compact && settings.debug === "off"
              ? "выкл"
              : debugText[settings.debug]
          }
          hint="FPS, пинг и битрейт поверх игры"
          pressed={settings.debug !== "off"}
          compact={compact}
          onClick={() => onChange({ debug: nextDebug[settings.debug] })}
        />
      </div>
    );
  }

  const graphs = settings.debug === "detailed";
  return (
    <div className="grid grid-cols-2 gap-2">
      <button
        type="button"
        onClick={() => setQuality(true)}
        className={cn(
          tile,
          "col-span-2 h-[60px] items-center gap-3 text-brand-muted",
        )}
      >
        <Gauge aria-hidden className="size-5" />
        <span className="text-[12.5px] leading-tight">
          <strong className="block text-[13px] font-semibold text-brand-text">
            Качество
          </strong>
          {settings.quality === "auto"
            ? "авто, под вашу сеть"
            : `${settings.resolution}, ${Math.min(settings.bitrateMbps, limits.maxBitrateMbps)} Мбит/с`}
        </span>
      </button>
      <Tile
        icon={MousePointerClick}
        title="Захват мыши"
        value={settings.windowMouseCapture ? "по клику" : "выключен"}
        hint="Клик по игре захватывает мышь, пока игра прячет курсор. Esc вернёт её. Вручную — Ctrl+Shift+клик"
        pressed={settings.windowMouseCapture}
        onClick={() =>
          onChange({ windowMouseCapture: !settings.windowMouseCapture })
        }
      />
      <Tile
        icon={MousePointer2}
        title="Курсор"
        value={settings.browserCursor ? "рисует браузер" : "рисует игра"}
        hint="В полном экране курсор браузера не отстаёт от руки. Уходит на соседний монитор — выключите"
        pressed={settings.browserCursor}
        onClick={() => onChange({ browserCursor: !settings.browserCursor })}
      />
      {layoutTile(false)}
      <Tile
        icon={Activity}
        title="Графики"
        value={graphs ? "поверх игры" : "выключены"}
        hint="Подробная статистика: время кадра, пинг и битрейт"
        pressed={graphs}
        onClick={() => onChange({ debug: graphs ? "off" : "detailed" })}
      />
      {gamepad !== undefined && (
        <Tile
          icon={Gamepad2}
          title="Геймпад"
          value="показать на экране"
          hint="Игра займёт всё окно, кнопки лягут поверх неё"
          pressed={gamepad.on}
          onClick={gamepad.toggle}
        />
      )}
      {onTutorial !== undefined && (
        <button
          type="button"
          onClick={onTutorial}
          className={cn(
            tile,
            "col-span-2 h-11 items-center gap-3 text-[12.5px] text-brand-muted",
          )}
        >
          <GraduationCap aria-hidden className="size-[19px]" />
          Пройти обучение ещё раз
        </button>
      )}
    </div>
  );
}
