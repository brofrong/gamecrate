import type { BrandMeta } from "@cg/brands";
import { LiveLogo } from "@/shared/brand/LiveLogo";
import { Logo } from "@/shared/brand/Logo";
import type { WebBrand } from "..";

export const gamecrate: Omit<WebBrand, keyof BrandMeta> = {
  Logo,
  LiveMark: LiveLogo,
  tagline: "Games in containers",
  monetization: { kind: "own" },
  overrides: {},
};
