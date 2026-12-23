// Даты — по Москве. `plan` не загрузился — панель не рисуется, как `ActiveSessionPanel` без сессии.
import type { PlayerPlan } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { Ticket } from "lucide-react";
import type * as React from "react";
import { useBrand } from "@/brands";
import { Panel, PanelHeader } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";
import { formatMinutes, formatPlanDate } from "@/features/plans/planFormat";

export function PlanPanel({
  plan,
  children,
}: {
  plan: PlayerPlan | undefined;
  /** Своё у страницы — под датой пополнения. */
  children?: React.ReactNode;
}) {
  const { monetization } = useBrand();
  if (plan === undefined) return null;

  const remaining =
    plan.remainingMinutes === null
      ? "без лимита"
      : `осталось ${formatMinutes(plan.remainingMinutes)}`;

  return (
    <Panel>
      <PanelHeader icon={<Ticket className="size-4" />} title="Тариф" />
      <p className="text-lg font-semibold text-[#eef1ff]">{plan.tariff.name}</p>
      <p className="text-sm text-[#cfd3e6]">{remaining}</p>
      {plan.grantEndsAt !== null && (
        <p className="text-sm text-[#8a90a8]">
          до {formatPlanDate(plan.grantEndsAt)}
        </p>
      )}
      {plan.nextRefillAt !== null && (
        <p className="text-sm text-[#8a90a8]">
          пополнение {formatPlanDate(plan.nextRefillAt)}
        </p>
      )}
      {children}
      <Button asChild size="sm" variant="secondary">
        <Link to="/app/plans">
          {monetization.kind === "own" ? "Докупить" : "Подписка"}
        </Link>
      </Button>
    </Panel>
  );
}
