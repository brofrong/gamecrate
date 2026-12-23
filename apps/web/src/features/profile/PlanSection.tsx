// Оплаты на сайте пока нет: карта, автопродление и история платежей — заглушки.
import type { PlayerPlan } from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useBrand } from "@/brands";
import { formatPlanDate, formatPlanMinutes } from "@/features/plans";
import { accountPlanAtom } from "@/features/plans/rpc";
import { useStalled } from "@/shared/lib/useStalled";
import {
  Panel,
  PanelRow,
  PanelRows,
  PanelTag,
  PanelTitle,
} from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";

/** Доля от месячного запаса; купленные сверху часы могут превысить его. */
const remainingShare = ({ tariff, remainingMinutes }: PlayerPlan) =>
  tariff.monthlyMinutes === null ||
  tariff.monthlyMinutes === 0 ||
  remainingMinutes === null
    ? null
    : Math.min(1, remainingMinutes / tariff.monthlyMinutes);

function CurrentPlan({ plan }: { plan: PlayerPlan }) {
  const { monetization } = useBrand();
  const share = remainingShare(plan);
  const details = [
    plan.remainingMinutes === null
      ? "Без лимита времени"
      : `Осталось ${formatPlanMinutes(plan.remainingMinutes)}`,
    plan.nextRefillAt !== null &&
      `пополнение ${formatPlanDate(plan.nextRefillAt)}`,
    plan.grantEndsAt !== null &&
      `действует до ${formatPlanDate(plan.grantEndsAt)}`,
  ].filter((text) => text !== false);
  return (
    <Panel>
      <div>
        <p className="text-[13px] text-[#8a90a8]">Ваш тариф</p>
        <h2 className="text-[22px] font-bold">{plan.tariff.name}</h2>
      </div>
      {share !== null && (
        <div
          aria-hidden
          className="h-1.5 overflow-hidden rounded-full bg-[#262a36]"
        >
          <div
            className="h-full rounded-full bg-brand-cyan"
            style={{ width: `${share * 100}%` }}
          />
        </div>
      )}
      <p className="text-[13px] text-[#8a90a8]">{details.join(" · ")}</p>
      <Button asChild size="sm" className="self-start">
        <Link to="/app/plans">
          {monetization.kind === "own" ? "Все тарифы" : "Подписка"}
        </Link>
      </Button>
    </Panel>
  );
}

function PaymentStubs() {
  return (
    <>
      <Panel>
        <PanelTitle
          title="Способ оплаты"
          tag={<PanelTag tone="muted">скоро</PanelTag>}
        />
        <PanelRows>
          <PanelRow
            title="Карта не привязана"
            hint="Оплата на сайте скоро появится"
          >
            <Button variant="secondary" size="sm" disabled>
              Привязать карту
            </Button>
          </PanelRow>
          <PanelRow title="Автопродление" hint="Заработает вместе с оплатой">
            <Switch aria-label="Автопродление" checked={false} disabled />
          </PanelRow>
        </PanelRows>
      </Panel>
      <Panel>
        <PanelTitle title="История платежей" hint="Платежей пока нет" />
      </Panel>
    </>
  );
}

export function PlanSection() {
  const { monetization } = useBrand();
  const result = useAtomValue(accountPlanAtom);
  const reload = useAtomRefresh(accountPlanAtom);
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(result));

  return (
    <>
      {AsyncResult.isSuccess(result) ? (
        <CurrentPlan plan={result.value} />
      ) : AsyncResult.isFailure(result) || stalled ? (
        <ServerUnreachable
          onRetry={() => {
            restartWait();
            reload();
          }}
        />
      ) : (
        <Skeleton className="h-40 rounded-[20px]" />
      )}
      {monetization.kind === "own" ? (
        <PaymentStubs />
      ) : (
        <Panel>
          <PanelTitle title={monetization.title} hint={monetization.text} />
        </Panel>
      )}
    </>
  );
}
