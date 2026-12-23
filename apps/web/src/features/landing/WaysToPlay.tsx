// Сплошные плитки одним цветом: браузер, приложения, дневник, обрыв связи.
import { useEffect, useState } from "react";
import poster from "@/assets/landing/landing-stream.jpg";
import { useBrand } from "@/brands";
import { DownloadLink } from "@/features/download";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cn } from "@/shared/lib/utils";
import { apps, trendingAppIds } from "./data";
import { GameCard } from "./GameCard";
import { SectionHead } from "./SectionHead";

export function WaysToPlay() {
  const own = useBrand().id === "gamecrate";
  return (
    <section id="play" className="relative py-[90px]">
      <div className="mx-auto max-w-[1180px] px-4 sm:px-7">
        <SectionHead
          label="Где играть"
          title={own ? "В браузере или в\u00a0приложении" : "Прямо в браузере"}
        >
          Игра, сохранения и настройки одни и те же, откуда бы ты ни зашёл.
        </SectionHead>
        <div className="grid gap-4 min-[860px]:grid-cols-12">
          <Tile
            title="Открыл сайт и играешь"
            text="Ставить ничего не нужно. Зашёл с любого компьютера, и твои игры уже там."
            className={cn(
              "bg-brand-accent-2 text-brand-on-accent",
              own ? "min-[860px]:col-span-5" : "min-[860px]:col-span-12",
            )}
          >
            <div
              aria-hidden="true"
              className={cn(
                "-mr-7 -mb-7 ml-auto w-full overflow-hidden rounded-tl-2xl border-t border-l border-white/25 bg-[#0b0e1f] shadow-[0_20px_50px_rgba(0,0,0,0.35)] min-[560px]:-mr-8 min-[560px]:-mb-8",
                !own && "min-[860px]:-mt-36 min-[860px]:max-w-[560px]",
              )}
            >
              <div className="flex items-center gap-1.5 px-3.5 py-2.5">
                <i className="size-2.5 rounded-full bg-white/25" />
                <i className="size-2.5 rounded-full bg-white/25" />
                <i className="size-2.5 rounded-full bg-white/25" />
                <span className="ml-2 h-5 flex-1 rounded-md bg-white/10" />
              </div>
              <img
                src={poster}
                alt=""
                loading="lazy"
                className="block aspect-[16/8] w-full object-cover object-top"
              />
            </div>
          </Tile>

          {own && (
            <Tile
              title="Или поставь приложение"
              text="Отдельное окно на весь экран. Подойдёт очередь, пришлёт уведомление."
              className="bg-[#161a2c] text-brand-text min-[860px]:col-span-7"
            >
              <ul className="grid gap-x-8 min-[480px]:grid-cols-2">
                {apps.map((app) => (
                  <li
                    key={app.name}
                    className={cn(
                      "flex items-baseline justify-between gap-3 border-t border-white/12 py-3.5 text-[clamp(24px,2.6vw,32px)] leading-none font-extrabold tracking-[-0.04em]",
                      !app.ready && "text-brand-muted",
                    )}
                  >
                    {app.name}
                    {!app.ready && (
                      <span className="text-sm font-semibold tracking-normal text-brand-warn">
                        скоро
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              <DownloadLink className="mt-5 inline-flex h-12 items-center rounded-xl bg-white px-6 text-[15px] font-bold text-[#0a0d1c] transition-transform hover:-translate-y-px" />
            </Tile>
          )}

          <Tile
            title="Дневник игр"
            text="В какие дни и во что играл, какие достижения открыл. Месяц можно отправить друзьям картинкой."
            className="bg-[#eceef6] text-[#0a0d1c] min-[860px]:col-span-7"
          >
            <Diary />
          </Tile>

          <Tile
            title="Связь пропала, игра ждёт"
            text="Несколько минут игра стоит на месте. Вернулся и продолжил."
            className="bg-brand-accent text-[#0a0d1c] min-[860px]:col-span-5"
          >
            <Reconnect />
          </Tile>
        </div>

        {own && (
          <div className="mt-16">
            <div className="grid gap-x-14 gap-y-3 min-[900px]:grid-cols-[1fr_1.15fr]">
              <h3 className="text-[26px] leading-tight font-extrabold tracking-[-0.03em] text-balance">
                Не знаешь, во что поиграть?
              </h3>
              <p className="text-[17px] leading-[1.55] text-brand-muted">
                В разделе{" "}
                <b className="font-semibold text-brand-text">«В тренде»</b>{" "}
                видно, во что играют сейчас. Понравилась игра — купи её в Steam
                и запускай.
              </p>
            </div>
            <div className="mt-9 grid grid-cols-3 gap-3 min-[720px]:grid-cols-6 min-[720px]:gap-4">
              {trendingAppIds.map((appId) => (
                <GameCard key={appId} appId={appId} />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Tile({
  title,
  text,
  className,
  children,
}: {
  title: string;
  text: string;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex min-h-[380px] flex-col overflow-hidden rounded-[26px] p-7 min-[560px]:p-8",
        className,
      )}
    >
      <h3 className="text-[clamp(26px,2.8vw,38px)] leading-[1.04] font-extrabold tracking-[-0.04em] text-balance">
        {title}
      </h3>
      <p className="mt-3 max-w-[42ch] text-[17px] leading-[1.45] font-medium opacity-80">
        {text}
      </p>
      <div className="mt-auto pt-8">{children}</div>
    </div>
  );
}

/** Сколько играл в день, 0–4: пример, а не чьи-то данные. */
const DIARY = [0, 1, 0, 2, 4, 3, 0, 0, 1, 1, 3, 4, 4, 1, 0, 2, 0, 1, 4, 3, 2];
const LEVEL = [0.1, 0.3, 0.55, 0.78, 1];

function Diary() {
  return (
    <div aria-hidden="true" className="grid grid-cols-7 gap-1.5 sm:gap-2">
      {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((day) => (
        <span key={day} className="text-center text-[13px] font-semibold">
          {day}
        </span>
      ))}
      {DIARY.map((level, i) => (
        <span
          key={i}
          className="relative h-9 overflow-hidden rounded-lg sm:h-11"
        >
          <i
            className={cn(
              "absolute inset-0",
              level === 0 ? "bg-[#0a0d1c]" : "bg-brand-accent-2",
            )}
            style={{ opacity: LEVEL[level] }}
          />
        </span>
      ))}
    </div>
  );
}

const WAIT_FROM = 299;
/** Столько секунд ждём, потом столько показываем «снова в игре». */
const WAIT_TICKS = 9;
const BACK_TICKS = 4;

function Reconnect() {
  const reduced = usePrefersReducedMotion();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const timer = setInterval(
      () => setTick((t) => (t + 1) % (WAIT_TICKS + BACK_TICKS)),
      1000,
    );
    return () => clearInterval(timer);
  }, [reduced]);
  const back = tick >= WAIT_TICKS;
  const left = WAIT_FROM - Math.min(tick, WAIT_TICKS - 1);
  return (
    <div aria-hidden="true">
      <div className="text-[clamp(84px,10vw,132px)] leading-[0.85] font-extralight tracking-[-0.06em] tabular-nums">
        {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </div>
      <div className="mt-5 flex items-center gap-2.5 text-[17px] font-bold">
        <i
          className={cn(
            "size-3 rounded-full transition-colors",
            back ? "bg-[#0a7a3f]" : "bg-[#0a0d1c]/40",
          )}
        />
        {back ? "Ты снова в игре" : "Ждём тебя"}
      </div>
    </div>
  );
}
