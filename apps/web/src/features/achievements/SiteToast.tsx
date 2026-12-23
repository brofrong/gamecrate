import { Link } from "@tanstack/react-router";
import { Button } from "@/shared/ui/button";
import { Badge } from "./Badge";

export function SiteToast({
  count,
  onOpen,
}: {
  count: number;
  onOpen: () => void;
}) {
  return (
    // `pointer-events-auto`: открытый диалог выключает нажатия всему `body`, тосты там же.
    <div className="ach-toast pointer-events-auto flex items-center gap-3 rounded-2xl border border-white/10 bg-[#0d0f14] py-2.5 pr-3 pl-2.5 text-[#eef1ff] shadow-lg">
      <Badge rarity="common" state="sealed" className="w-14 shrink-0" />
      <b className="text-[15px]">
        {count === 1 ? "Новая ачивка" : `Новые ачивки: ${count}`}
      </b>
      <Button asChild size="sm" className="ml-2">
        <Link to="/app/achievements" onClick={onOpen}>
          Открыть
        </Link>
      </Button>
    </div>
  );
}
