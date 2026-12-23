import type { PlayerPlan } from "@cg/rpc";
import { formatMinutes } from "@/features/plans/planFormat";
import { PlanDetails } from "@/features/plans/PlanPanel";
import { HeaderPill } from "@/shared/shell/HeaderPill";

/** Остаток времени в шапке «Моих игр»; тариф не загрузился — кнопки нет. */
export function PlanButton({ plan }: { plan: PlayerPlan | undefined }) {
  if (plan === undefined) return null;
  const { remainingMinutes } = plan;
  return (
    <HeaderPill
      title="Тариф"
      warn={remainingMinutes !== null && remainingMinutes <= 0}
      label={
        remainingMinutes === null
          ? plan.tariff.name
          : `Осталось ${formatMinutes(remainingMinutes)}`
      }
    >
      <div className="flex flex-col gap-3">
        <PlanDetails plan={plan} />
      </div>
    </HeaderPill>
  );
}
