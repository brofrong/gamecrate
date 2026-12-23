import type { BrandMeta } from "@cg/brands";
import { LiveLogo } from "@/shared/brand/LiveLogo";
import { Logo } from "@/shared/brand/Logo";
import type { WebBrand } from "..";

export const gamecrate: Omit<WebBrand, keyof BrandMeta> = {
  Logo,
  LiveMark: LiveLogo,
  sealMark: {
    left: <path d="M34 70h36v9H43v19h18v-5H52v-8h18v22H34z" fill="#fff" />,
    right: <path d="M90 70h36v9H99v19h27v9H90z" fill="#fff" />,
  },
  tagline: "Games in containers",
  monetization: { kind: "own" },
  overrides: {},
};
