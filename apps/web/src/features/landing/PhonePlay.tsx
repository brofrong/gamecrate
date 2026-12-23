import { useState } from "react";
import { useBrand } from "@/brands";
import { GamepadDemo } from "@/features/gamepad";
import { cn } from "@/shared/lib/utils";
import { GameClip } from "./GameClip";
import { gamesById } from "./room/games";
import { SectionHead } from "./SectionHead";

/** Horizon, Cyberpunk, Avatar. */
export const phoneGames = gamesById([2420110, 1091500, 2840770]);

export function PhonePlay() {
  const own = useBrand().id === "gamecrate";
  const [index, setIndex] = useState(0);
  const facts = [
    [
      "Кнопки под твои пальцы",
      "Двигай, увеличивай, убирай лишние. Для каждой игры можно свою раскладку.",
    ],
    ["Есть геймпад? Подключай", "Экранные кнопки спрячутся сами."],
    own
      ? [
          "Браузер или приложение",
          "В браузере ставить ничего не нужно. Для Android есть и приложение.",
        ]
      : ["Прямо в браузере", "Ставить ничего не нужно."],
  ] as const;

  return (
    <section id="phone" className="relative overflow-clip py-[90px]">
      {/* `closest-side`: свечение гаснет до края блока, иначе край виден швом. */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(closest-side,rgb(var(--brand-accent-2-rgb)/0.3),transparent)]" />
      <div className="relative mx-auto max-w-[1180px] px-4 sm:px-7">
        <SectionHead
          label="С телефона"
          title="Геймпад уже на экране"
          align="center"
        >
          Игра идёт в облаке, поэтому телефон её потянет. Попробуй: кнопки
          нажимаются.
        </SectionHead>

        <div className="mx-auto aspect-[19.5/9] w-full max-w-[980px] rounded-[5.2%/11%] bg-[#1b2036] p-[1.1%] shadow-[0_40px_90px_rgba(0,0,0,0.6),inset_0_0_0_1.5px_rgba(255,255,255,0.22)]">
          <div className="relative size-full overflow-hidden rounded-[4.4%/9.6%] bg-black select-none [container-type:size]">
            {phoneGames.map(
              (game, i) =>
                i === index && <GameClip key={game.id} game={game} />,
            )}
            <GamepadDemo />
            <span
              aria-hidden="true"
              className="absolute top-1/2 left-[1.2%] h-[22%] w-[1.1%] -translate-y-1/2 rounded-full bg-black"
            />
          </div>
        </div>

        <div className="mt-7 flex flex-wrap justify-center gap-2">
          {phoneGames.map((game, i) => (
            <button
              key={game.id}
              type="button"
              aria-pressed={i === index}
              onClick={() => setIndex(i)}
              className={cn(
                "h-11 cursor-pointer rounded-full border px-4 text-sm font-semibold transition-colors",
                i === index
                  ? "border-transparent bg-white text-[#0a0d1c]"
                  : "border-white/16 text-[#c8cbe8] hover:border-white/40",
              )}
            >
              {game.name}
            </button>
          ))}
        </div>

        <div className="mt-12 grid gap-x-10 gap-y-6 min-[860px]:grid-cols-3">
          {facts.map(([title, text]) => (
            <div key={title}>
              <b className="block text-lg tracking-[-0.02em]">{title}</b>
              <span className="mt-1.5 block text-[15px] leading-normal text-brand-muted">
                {text}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
