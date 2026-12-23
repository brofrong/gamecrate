import type { AchievementId } from "@cg/rpc";
import { clock } from "./clock";
import { first } from "./first";
import { friends } from "./friends";
import { games } from "./games";
import { holidays } from "./holidays";
import { hours } from "./hours";
import type { Art } from "./kit";
import { meta } from "./meta";
import { secrets } from "./secrets";
import { steam } from "./steam";
import { tech } from "./tech";
import { together } from "./together";

/** Полная запись: ачивка без рисунка не проходит проверку типов. */
export const art: Record<AchievementId, Art> = {
  ...first,
  ...hours,
  ...clock,
  ...holidays,
  ...games,
  ...steam,
  ...friends,
  ...tech,
  ...together,
  ...secrets,
  ...meta,
};
