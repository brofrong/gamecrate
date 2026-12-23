import type { TrendingStat } from "@cg/rpc";
import { pluralize } from "@/shared/lib/plural";

const compact = new Intl.NumberFormat("ru", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const date = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long" });

export function statText(stat: TrendingStat): string {
  switch (stat._tag) {
    case "Crate":
      return stat.playing > 0
        ? `${stat.playing} ${pluralize(stat.playing, "играет", "играют", "играют")} сейчас`
        : `${stat.players} ${pluralize(stat.players, "игрок", "игрока", "игроков")} за ${stat.period === "week" ? "неделю" : "месяц"}`;
    case "Peak":
      return `до ${compact.format(stat.online)} онлайн`;
    case "Weeks":
      return `${stat.weeks} ${pluralize(stat.weeks, "неделя", "недели", "недель")} в топе`;
    case "Released":
      return `вышла ${date.format(new Date(stat.at))}`;
  }
}
