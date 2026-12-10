// «Настройки сессий» на вкладке «Настройки»: форма с текущими значениями, сохранение
// сразу применяется и к идущим сессиям.
import type { SessionSettings } from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { toast } from "sonner";
import { SessionSettingsForm } from "@/components/admin/SessionSettingsForm";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  sessionSettingsAtom,
  updateSessionSettingsArgs,
  updateSessionSettingsAtom,
} from "@/features/admin/rpc";
import { errorTag } from "@/shared/rpc";

/** Текст ошибки сохранения настроек по `_tag` ошибки RPC. */
const saveError = (tag: string | undefined) =>
  tag === "Forbidden" || tag === "Unauthorized"
    ? "Нет прав на изменение настроек — войдите как администратор"
    : "Не удалось сохранить настройки. Сервер отклонил значения или недоступен.";

export function SessionSettingsCard() {
  const settings = useAtomValue(sessionSettingsAtom);
  const update = useAtomSet(updateSessionSettingsAtom, {
    mode: "promiseExit",
  });

  const onSubmit = async (value: SessionSettings) => {
    const exit = await update(updateSessionSettingsArgs(value));
    if (Exit.isSuccess(exit)) {
      toast.success("Настройки сохранены");
      return null;
    }
    return saveError(errorTag(exit.cause));
  };

  return (
    <Card className="max-w-sm">
      <CardHeader>
        <CardTitle>Настройки сессий</CardTitle>
        <CardDescription>
          Применяются сразу, в том числе к идущим сессиям.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {AsyncResult.match(settings, {
          onInitial: () => (
            <div className="flex flex-col gap-3">
              {Array.from({ length: 5 }, (_, i) => (
                <Skeleton key={`settings-${i}`} className="h-14 w-full" />
              ))}
            </div>
          ),
          onFailure: () => (
            <p className="text-sm text-destructive">
              Не удалось загрузить настройки
            </p>
          ),
          onSuccess: ({ value }) => (
            <SessionSettingsForm initial={value} onSubmit={onSubmit} />
          ),
        })}
      </CardContent>
    </Card>
  );
}
