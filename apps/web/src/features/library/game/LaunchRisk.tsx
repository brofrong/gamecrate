// Игра скорее всего не заработает под Proton: строка на странице и вопрос перед запуском.
// Запуск не запрещаем: одиночный режим таких игр часто работает.
import type { LaunchRisk } from "@cg/rpc";
import { TriangleAlert } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";

const title = "Скорее всего, не заработает";

const names = new Intl.ListFormat("ru", { type: "conjunction" });

function riskReason(risk: LaunchRisk): string {
  switch (risk._tag) {
    case "AntiCheat": {
      const subject =
        risk.names.length === 1
          ? `Античит ${risk.names[0]} в этой игре не поддерживает`
          : `Античиты ${names.format(risk.names)} в этой игре не поддерживают`;
      return `${subject} Linux, на котором работают наши серверы. Онлайн, вероятно, не пустит; одиночный режим, если он есть, может работать.`;
    }
    case "Borked":
      return "По отзывам на ProtonDB игра не запускается на Linux, на котором работают наши серверы.";
  }
}

export function LaunchRiskNotice({ risk }: { risk: LaunchRisk }) {
  return (
    <div className="flex items-start gap-3 rounded-[14px] border border-[#ffd166]/35 bg-[#ffd166]/10 px-4 py-3 text-sm text-[#ffd166]">
      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p>
        <strong className="font-semibold">{title}.</strong> {riskReason(risk)}
      </p>
    </div>
  );
}

export function LaunchRiskDialog({
  risk,
  open,
  onOpenChange,
  onLaunch,
}: {
  risk: LaunchRisk;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLaunch: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{riskReason(risk)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Отмена</AlertDialogCancel>
          <AlertDialogAction onClick={onLaunch}>
            Всё равно запустить
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
