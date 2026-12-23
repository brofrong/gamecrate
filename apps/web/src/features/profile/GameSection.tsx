// Те же настройки, что в меню игры; сохраняются в аккаунт сразу, кнопки «Сохранить» нет.
import type { StreamSettings } from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useId } from "react";
import type * as React from "react";
import { accountPlanAtom } from "@/features/plans/rpc";
import { ManualQuality, useStreamSettings } from "@/features/session";
import { streamSettingsAtom } from "@/features/session/rpc";
import { useStalled } from "@/shared/lib/useStalled";
import { Panel, PanelRow, PanelRows, PanelTitle } from "@/shared/shell/Panel";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/shared/ui/toggle-group";

function SwitchRow({
  title,
  hint,
  checked,
  onChange,
}: {
  title: string;
  hint: React.ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <PanelRow title={title} titleFor={id} hint={hint}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </PanelRow>
  );
}

function StreamPreferences({
  settings,
  onChange,
}: {
  settings: StreamSettings;
  onChange: (patch: Partial<StreamSettings>) => void;
}) {
  const plan = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(accountPlanAtom)),
  );
  return (
    <>
      <Panel>
        <PanelTitle
          title="Картинка"
          hint="Действует на всех ваших устройствах"
        />
        <PanelRow
          title="Качество"
          hint="«Авто» подстраивается под ваш интернет"
        >
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="Качество"
            value={settings.quality}
            onValueChange={(value) => {
              if (value === "auto" || value === "manual")
                onChange({ quality: value });
            }}
          >
            <ToggleGroupItem value="auto" className="px-3">
              Авто
            </ToggleGroupItem>
            <ToggleGroupItem value="manual" className="px-3">
              Вручную
            </ToggleGroupItem>
          </ToggleGroup>
        </PanelRow>
        {settings.quality === "manual" && (
          <div className="grid gap-4 border-t border-white/[0.06] pt-3 text-sm">
            <ManualQuality
              settings={settings}
              onChange={onChange}
              {...(plan !== undefined && { limits: plan.tariff })}
            />
          </div>
        )}
      </Panel>
      <Panel>
        <PanelTitle title="Мышь и клавиатура" />
        <PanelRows>
          <SwitchRow
            title="Печатать на своей раскладке"
            hint="Нужно для чатов на русском. Без этого игры понимают клавиши на любой раскладке"
            checked={settings.localLayout}
            onChange={(localLayout) => onChange({ localLayout })}
          />
          <SwitchRow
            title="Курсор рисует браузер"
            hint="В полном экране курсор не отстаёт от руки. Уходит на соседний монитор — выключите"
            checked={settings.browserCursor}
            onChange={(browserCursor) => onChange({ browserCursor })}
          />
          <SwitchRow
            title="Захват мыши по клику"
            hint="Клик по игре захватывает мышь, пока игра прячет курсор. Esc вернёт её"
            checked={settings.windowMouseCapture}
            onChange={(windowMouseCapture) => onChange({ windowMouseCapture })}
          />
        </PanelRows>
      </Panel>
    </>
  );
}

export function GameSection() {
  const { settings, loaded, update } = useStreamSettings();
  const result = useAtomValue(streamSettingsAtom);
  const reload = useAtomRefresh(streamSettingsAtom);
  const [stalled, restartWait] = useStalled(!loaded);

  // До загрузки умолчания выглядели бы как выбор игрока.
  if (loaded)
    return <StreamPreferences settings={settings} onChange={update} />;
  if (AsyncResult.isFailure(result) || stalled) {
    return (
      <ServerUnreachable
        onRetry={() => {
          restartWait();
          reload();
        }}
      />
    );
  }
  return (
    <>
      <Skeleton className="h-32 rounded-[20px]" />
      <Skeleton className="h-52 rounded-[20px]" />
    </>
  );
}
