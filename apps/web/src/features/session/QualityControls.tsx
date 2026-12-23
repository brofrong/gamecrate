// Правки применяются сразу, ползунок — по отпусканию; разрешение только сохраняется и
// применится со следующего запуска.
import {
  capResolution,
  maxBitrateMbps as globalMaxBitrateMbps,
  minBitrateMbps,
  type StreamResolution,
  type StreamSettings,
} from "@cg/rpc";
import { Lock } from "lucide-react";
import { useId, useState } from "react";
import { Slider } from "@/shared/ui/slider";
import { Switch } from "@/shared/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/shared/ui/toggle-group";

const resolutions: ReadonlyArray<StreamResolution> = ["720p", "1080p", "1440p"];

/** Потолок качества тарифа. Плана ещё нет — `Player` подставляет `noQualityLimits`. */
export type QualityLimits = {
  readonly maxResolution: StreamResolution;
  readonly maxBitrateMbps: number;
};

export const noQualityLimits: QualityLimits = {
  maxResolution: "1440p",
  maxBitrateMbps: globalMaxBitrateMbps,
};

/** Значение `ToggleGroup` как один из `options`; пустой выбор (снятие нажатого) — `undefined`. */
export const pick = <T extends string>(
  options: ReadonlyArray<T>,
  value: string,
): T | undefined => options.find((option) => option === value);

const note = "text-xs text-muted-foreground";

/** Битрейт и разрешение: действуют, пока `quality` — `manual`. */
export function ManualQuality({
  settings,
  onChange,
  limits = noQualityLimits,
}: {
  settings: StreamSettings;
  onChange: (patch: Partial<StreamSettings>) => void;
  /** План не загрузился — без ограничения (`noQualityLimits`). */
  limits?: QualityLimits;
}) {
  const ids = useId();
  // Значение под пальцем, пока ползунок тянут; отпустили — `null`, на экране снова `settings`.
  const [dragMbps, setDragMbps] = useState<number | null>(null);
  const sliderMaxMbps = Math.min(globalMaxBitrateMbps, limits.maxBitrateMbps);
  const lockedResolution = (resolution: StreamResolution) =>
    capResolution(resolution, limits.maxResolution) !== resolution;
  const anyLocked = resolutions.some(lockedResolution);

  return (
    <>
      <div className="grid gap-2">
        <div className="flex items-baseline justify-between">
          <span>Битрейт</span>
          <span className="font-mono tabular-nums">
            {Math.min(dragMbps ?? settings.bitrateMbps, sliderMaxMbps)} Мбит/с
          </span>
        </div>
        <Slider
          thumbLabel="Битрейт"
          min={minBitrateMbps}
          max={sliderMaxMbps}
          step={1}
          value={[Math.min(dragMbps ?? settings.bitrateMbps, sliderMaxMbps)]}
          onValueChange={([value]) => {
            if (value !== undefined) setDragMbps(value);
          }}
          onValueCommit={([value]) => {
            setDragMbps(null);
            if (value !== undefined) onChange({ bitrateMbps: value });
          }}
        />
        <p className={note}>максимум; при плохой сети будет ниже</p>
      </div>
      <div className="grid gap-2">
        <span id={`${ids}-resolution`}>Разрешение</span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          className="w-full"
          aria-labelledby={`${ids}-resolution`}
          value={settings.resolution}
          onValueChange={(value) => {
            const resolution = pick(resolutions, value);
            if (resolution !== undefined && !lockedResolution(resolution))
              onChange({ resolution });
          }}
        >
          {resolutions.map((resolution) => {
            const locked = lockedResolution(resolution);
            return (
              <ToggleGroupItem
                key={resolution}
                value={resolution}
                disabled={locked}
                aria-disabled={locked}
              >
                {locked && <Lock className="size-3" />}
                {resolution}
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        <p className={note}>со следующего запуска</p>
        {anyLocked && <p className={note}>Доступно в тарифе выше</p>}
      </div>
    </>
  );
}

export function QualityControls(props: {
  settings: StreamSettings;
  onChange: (patch: Partial<StreamSettings>) => void;
  limits?: QualityLimits;
}) {
  const { settings, onChange } = props;
  const id = useId();
  const manual = settings.quality === "manual";

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id}>Авто — под вашу сеть</label>
        <Switch
          id={id}
          checked={!manual}
          onCheckedChange={(checked) =>
            onChange({ quality: checked ? "auto" : "manual" })
          }
        />
      </div>
      {manual && <ManualQuality {...props} />}
    </>
  );
}
