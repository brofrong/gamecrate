import type { AchievementId } from "@cg/rpc";
import type { Rule } from "../Rule";
import { clock } from "./clock";
import { first } from "./first";
import { friends } from "./friends";
import { games } from "./games";
import { holidays } from "./holidays";
import { hours } from "./hours";
import { meta } from "./meta";
import { secrets } from "./secrets";
import { steam } from "./steam";
import { tech } from "./tech";
import { together } from "./together";

/** Порядок показа — `achievementIds` в `@cg/rpc/literals`. */
export const catalog: Readonly<Record<AchievementId, Rule>> = {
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
