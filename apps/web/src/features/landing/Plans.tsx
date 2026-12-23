// Тарифы — три игровых мира рядом: выбранный раскрывается и оживает. На широком экране открыт
// один, на телефоне открытые не закрываются: иначе блок над пальцем схлопнулся бы и нажатый
// тариф уехал бы с экрана.
import { Check, Clock3 } from "lucide-react";
import { useState } from "react";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { cn } from "@/shared/lib/utils";
import { type Plan, plans } from "./data";
import { GameClip } from "./GameClip";
import { PlayButton } from "./PlayButton";
import { gamesById, type RoomGame } from "./room/games";

/** Разряды вручную: Intl в ru-RU не делит 4 цифры. */
export const formatRub = (n: number) =>
  `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f")}\u00a0₽`;

/** Avatar, Cyberpunk, Wukong — по порядку тарифов. */
const worlds = gamesById([2840770, 1091500, 2358720]);
const POPULAR = Math.max(
  0,
  plans.findIndex((plan) => plan.popular),
);

export function Plans() {
  const wide = useMediaQuery("(min-width: 860px)");
  const [active, setActive] = useState(POPULAR);
  const [opened, setOpened] = useState<ReadonlySet<number>>(
    () => new Set([POPULAR]),
  );
  const open = (i: number) => {
    setActive(i);
    setOpened((prev) => new Set(prev).add(i));
  };

  return (
    <section id="plans" className="relative overflow-clip pt-[84px] pb-20">
      <div className="mx-auto mb-8 grid max-w-[1180px] items-end gap-x-14 gap-y-4 px-4 sm:px-7 min-[1000px]:grid-cols-[auto_minmax(0,1fr)]">
        <h2 className="text-[clamp(38px,4.7vw,60px)] leading-[0.98] font-extrabold tracking-[-0.045em] min-[1000px]:whitespace-nowrap">
          Платишь за часы игры
        </h2>
        <p className="leading-[1.45] text-[#a9aed3]">
          Считаем время от запуска игры до выхода. Пока выбираешь игру на сайте,
          часы не тратятся. Что не наиграл, переносится на следующий месяц.
        </p>
      </div>
      <div className="flex max-[859px]:flex-col max-[859px]:gap-2 min-[860px]:h-[clamp(540px,68svh,700px)]">
        {plans.map((plan, i) => (
          <World
            key={plan.name}
            plan={plan}
            game={worlds[i] as RoomGame}
            place={i === 0 ? "first" : i === plans.length - 1 ? "last" : "mid"}
            open={wide ? active === i : opened.has(i)}
            onOpen={() => open(i)}
          />
        ))}
      </div>
      <p className="mx-auto mt-6 max-w-[1180px] px-4 text-[15px] text-brand-muted sm:px-7">
        Цены предварительные. Оплата на сайте скоро появится.
      </p>
    </section>
  );
}

/** Границы косые: блок наклонён, а картинка и текст внутри наклонены обратно. */
function World({
  plan,
  game,
  place,
  open,
  onOpen,
}: {
  plan: Plan;
  game: RoomGame;
  place: "first" | "mid" | "last";
  open: boolean;
  onOpen: () => void;
}) {
  return (
    <div
      // Только мышь: палец при прокрутке тоже «входит» в блок.
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") onOpen();
      }}
      data-open={open ? "" : undefined}
      className={cn(
        "relative min-w-0 overflow-hidden transition-[flex-grow,height] duration-700 ease-[cubic-bezier(.3,0,.1,1)] motion-reduce:transition-none min-[860px]:basis-0 min-[860px]:-skew-x-[7deg] min-[860px]:border-r-4 min-[860px]:border-brand-bg",
        place === "first" && "min-[860px]:-ml-[60px]",
        place === "last" && "min-[860px]:-mr-[60px]",
        open
          ? "grow-[2.3] max-[859px]:h-[560px]"
          : "grow max-[859px]:h-[172px]",
      )}
    >
      <div
        className={cn(
          "absolute inset-y-0 -inset-x-[70px] transition-[filter] duration-700 min-[860px]:skew-x-[7deg]",
          !open && "brightness-[.45] saturate-[.35]",
        )}
      >
        <GameClip game={game} active={open} />
      </div>
      <div
        className={cn(
          "absolute inset-0",
          open
            ? "bg-[linear-gradient(0deg,rgba(5,6,15,0.96)_8%,rgba(5,6,15,0.72)_46%,rgba(5,6,15,0.05)_80%)]"
            : "bg-[linear-gradient(0deg,rgba(5,6,15,0.9),rgba(5,6,15,0.1)_70%)]",
        )}
      />
      {/* Остаётся и у открытого: исчезни кнопка после нажатия, клавиатура потеряла бы фокус. */}
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Тариф ${plan.name}: подробнее`}
        onClick={onOpen}
        className={cn(
          "absolute inset-0 focus-visible:outline-3 focus-visible:-outline-offset-8 focus-visible:outline-brand-cyan",
          !open && "cursor-pointer",
        )}
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 flex flex-col p-5 transition-[padding] duration-700 motion-reduce:transition-none min-[860px]:skew-x-[7deg] min-[860px]:p-9",
          place === "first" && "min-[860px]:pl-[100px]",
          // Открытый встаёт под заголовок; закрытому такой отступ оставил бы полполосы.
          place === "first" &&
            open &&
            "min-[860px]:pl-[max(100px,calc((100vw-1180px)/2+105px))]",
          place === "last" && "min-[860px]:pr-[90px]",
        )}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3
            className={cn(
              "font-bold tracking-[-0.02em]",
              open ? "text-2xl" : "text-xl",
            )}
          >
            {plan.name}
          </h3>
          {plan.popular && (
            <span className="rounded-md bg-white px-2 py-0.5 text-[13px] font-bold text-[#0a0d1c]">
              Популярный
            </span>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-3">
          <span
            className={cn(
              "leading-[0.86] font-extrabold tracking-[-0.06em] tabular-nums transition-[font-size] duration-700 motion-reduce:transition-none",
              open
                ? "text-[clamp(104px,11.5vw,180px)]"
                : "text-[clamp(54px,6vw,92px)]",
            )}
          >
            {plan.hours}
          </span>
          <span className={cn("font-bold", open ? "text-2xl" : "text-lg")}>
            часов
          </span>
        </div>
        <div
          className={cn(
            "mt-3 font-bold whitespace-nowrap",
            open ? "text-2xl" : "text-lg",
          )}
        >
          {formatRub(plan.priceRub)}{" "}
          <span className="text-[15px] font-medium text-[#c3c7e6]">
            в месяц{open && `, ${formatRub(plan.perHourRub)} за час`}
          </span>
        </div>
        {open && (
          <div className="mt-5 grid animate-[gc-plan-in_.6s_.15s_both] gap-5 motion-reduce:animate-none min-[1100px]:grid-cols-[minmax(0,1fr)_auto] min-[1100px]:items-end">
            <ul className="grid gap-2 min-[560px]:grid-cols-2 min-[560px]:gap-x-6">
              {plan.features.map((f) => (
                <li
                  key={f.text}
                  className="flex items-start gap-2.5 text-[15px] leading-snug"
                >
                  {f.soon ? (
                    <Clock3
                      aria-hidden="true"
                      className="mt-0.5 size-4 shrink-0 text-brand-warn"
                    />
                  ) : (
                    <Check
                      aria-hidden="true"
                      strokeWidth={3}
                      className="mt-0.5 size-4 shrink-0 text-brand-ok"
                    />
                  )}
                  {f.text}
                  {f.soon && " скоро"}
                </li>
              ))}
            </ul>
            <PlayButton
              variant="primary"
              className="pointer-events-auto justify-center px-8"
            >
              Начать играть
            </PlayButton>
          </div>
        )}
      </div>
    </div>
  );
}
