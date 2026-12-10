// Выключение EGS только прячет каталог и запрещает новую привязку: у уже вошедших
// игроков `AdminGames.egs` и `epic.*` продолжают работать. Риск — неофициальный вход Epic
// (device code через Heroic/Legendary), как в `features/account/EpicLogin.tsx`.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { toast } from "sonner";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import {
  adminEgsAtom,
  adminUpdateEgsArgs,
  adminUpdateEgsAtom,
} from "@/features/admin/rpc";

export function EgsSettingsCard() {
  const settings = useAtomValue(adminEgsAtom);
  const update = useAtomSet(adminUpdateEgsAtom, { mode: "promiseExit" });

  const onToggle = async (checked: boolean) => {
    const exit = await update(adminUpdateEgsArgs({ enabled: checked }));
    if (Exit.isFailure(exit)) toast.error("Не удалось переключить магазин");
    else
      toast.success(
        checked ? "Epic Games Store включён" : "Epic Games Store выключен",
      );
  };

  return (
    <Card className="max-w-sm">
      <CardHeader>
        <CardTitle>Epic Games Store</CardTitle>
        <CardDescription>
          Вход идёт неофициальным путём, как в Heroic и Legendary. Epic может
          закрыть его без предупреждения.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {AsyncResult.match(settings, {
          onInitial: () => <Skeleton className="h-9 w-full" />,
          onFailure: () => (
            <p className="text-sm text-destructive">
              Не удалось загрузить настройки
            </p>
          ),
          onSuccess: ({ value }) => (
            <div className="flex items-center gap-2">
              <Switch
                id="egs-enabled"
                checked={value.enabled}
                onCheckedChange={(checked) => void onToggle(checked)}
              />
              <label htmlFor="egs-enabled" className="text-sm font-medium">
                Включён
              </label>
            </div>
          ),
        })}
      </CardContent>
    </Card>
  );
}
