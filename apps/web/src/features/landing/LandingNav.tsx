// Якоря в шапке помещаются с 980px, уже — в меню. «Играть» занимает место «Войти», когда
// кнопка первого экрана уехала вверх.
import { Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useBrand } from "@/brands";
import { BrandLogo } from "@/shared/brand/BrandLogo";
import { useScrollProgress } from "@/features/landing/useScrollProgress";
import { cn } from "@/shared/lib/utils";
import { PlayButton } from "./PlayButton";

export const navLinks = [
  ["#how", "Как работает"],
  ["#tech", "Технология"],
  ["#phone", "С телефона"],
  ["#friends", "С друзьями"],
  ["#play", "Где играть"],
  ["#plans", "Тарифы"],
  ["#faq", "FAQ"],
] as const;

/** Доля высоты окна: к этой прокрутке кнопка первого экрана скрылась. */
const PLAY_AFTER = 0.6;

export function LandingNav() {
  const brand = useBrand();
  // У партнёрской витрины секция «Тарифы» — подписка у партнёра (тот же якорь).
  const links = navLinks.map(([href, name]) =>
    href === "#plans" && brand.monetization.kind === "partner"
      ? ([href, "Подписка"] as const)
      : ([href, name] as const),
  );
  const progress = useScrollProgress();
  const [solid, setSolid] = useState(false);
  const [past, setPast] = useState(false);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setSolid(window.scrollY > 40);
      setPast(window.scrollY > window.innerHeight * PLAY_AFTER);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <nav
      onKeyDown={(e) => {
        if (e.key === "Escape") setMenu(false);
      }}
      className={cn(
        "fixed inset-x-0 top-0 z-50 border-b border-transparent transition-[background-color,border-color] duration-300",
        (solid || menu) &&
          "solid border-brand-line bg-[rgba(5,6,15,0.7)] backdrop-blur-[14px]",
      )}
    >
      <div className="mx-auto flex h-[68px] max-w-[1180px] items-center justify-between px-4 sm:px-7">
        <a href="#top" className="flex items-center" aria-label={brand.name}>
          <BrandLogo progress={progress} height={36} title={brand.name} />
        </a>
        <div className="hidden items-center gap-6 text-sm text-brand-muted min-[980px]:flex">
          {links.map(([href, name]) => (
            <a
              key={href}
              href={href}
              className="transition-colors hover:text-brand-text"
            >
              {name}
            </a>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <PlayButton
            variant={past ? "primary" : "ghost"}
            className="h-11 px-5"
          />
          <button
            type="button"
            aria-label={menu ? "Закрыть меню" : "Открыть меню"}
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
            className="grid size-11 cursor-pointer place-items-center rounded-xl border border-white/12 bg-white/6 min-[980px]:hidden"
          >
            {menu ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
      </div>
      {menu && (
        <div className="grid max-h-[calc(100svh-68px)] overflow-y-auto border-t border-brand-line bg-brand-bg px-4 pt-2 pb-6 sm:px-7 min-[980px]:hidden">
          {links.map(([href, name]) => (
            <a
              key={href}
              href={href}
              onClick={() => setMenu(false)}
              className="border-b border-brand-line py-3.5 text-xl font-bold tracking-[-0.02em]"
            >
              {name}
            </a>
          ))}
        </div>
      )}
    </nav>
  );
}
