import type { LaunchRisk, ProtonTier } from "@cg/rpc";

/** Античит важнее тира: он называет причину, а тир у таких игр бывает и «silver». */
export const riskOf = (
  antiCheats: ReadonlyArray<string>,
  tier: ProtonTier,
): LaunchRisk | undefined => {
  if (antiCheats.length > 0) return { _tag: "AntiCheat", names: antiCheats };
  return tier === "borked" ? { _tag: "Borked" } : undefined;
};
