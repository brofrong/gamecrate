import { Sparkles } from "lucide-react";
import type { Fact } from "@/features/time/diary";
import { Panel, PanelHeader } from "@/shared/shell/Panel";

export function StylePanel({ facts }: { facts: ReadonlyArray<Fact> }) {
  if (facts.length === 0) return null;
  return (
    <Panel>
      <PanelHeader icon={<Sparkles className="size-4" />} title="Твой стиль" />
      <dl className="flex flex-col gap-3">
        {facts.map((fact) => (
          <div key={fact.label} className="flex flex-col gap-0.5">
            <dt className="text-xs text-[#8a90a8]">{fact.label}</dt>
            <dd className="text-base font-semibold text-[#eef1ff]">
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}
