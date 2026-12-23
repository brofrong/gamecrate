// Прокрутка ведёт переписку в телефоне: вопрос набирается, улетает в чат, сервис печатает и
// отвечает. Все ответы сразу есть в разметке — их читает программа чтения с экрана. При reduced
// motion и в низком окне закрепления нет, чат целиком прокручивается сам.
import { useEffect, useRef, useState } from "react";
import { useBrand } from "@/brands";
import { BrandLogo } from "@/shared/brand/BrandLogo";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cn } from "@/shared/lib/utils";
import { faq } from "./data";
import { chatFrame, chatTime, progressOf, START } from "./faqTimeline";
import { trackProgress } from "./tech/timeline";

const questions = faq.map((f) => f.q);
/** Реже этого шага перерисовывать нечего: за него набирается меньше одной буквы. */
const STEPS_PER_QUESTION = 50;

const clock = (minutes: number) => `21:${String(minutes).padStart(2, "0")}`;

export function FaqChat() {
  const brand = useBrand();
  const reduced = usePrefersReducedMotion();
  const short = useMediaQuery("(max-height: 559px)");
  const pinned = !reduced && !short;
  const trackRef = useRef<HTMLDivElement>(null);
  const [time, setTime] = useState(START);

  useEffect(() => {
    if (!pinned) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const track = trackRef.current;
      if (!track) return;
      const progress = trackProgress(
        track.getBoundingClientRect().top,
        track.offsetHeight,
        window.innerHeight,
      );
      setTime(
        Math.round(chatTime(progress, faq.length) * STEPS_PER_QUESTION) /
          STEPS_PER_QUESTION,
      );
    };
    const schedule = () => {
      frame ||= requestAnimationFrame(read);
    };
    schedule();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [pinned]);

  const chat = chatFrame(pinned ? time : faq.length, questions);

  const goTo = (index: number) => {
    const track = trackRef.current;
    if (!track) return;
    const travel = track.offsetHeight - window.innerHeight;
    window.scrollTo({
      top:
        track.getBoundingClientRect().top +
        window.scrollY +
        progressOf(index, faq.length) * travel,
      behavior: "smooth",
    });
  };

  return (
    <section id="faq" className="relative">
      <div ref={trackRef} className={pinned ? "h-[310vh]" : undefined}>
        <div
          className={cn(
            "mx-auto grid max-w-[1080px] items-center gap-x-16 px-4 sm:px-7 min-[900px]:grid-cols-[minmax(0,1fr)_390px]",
            pinned
              ? "sticky top-0 h-svh max-[899px]:grid-rows-[auto_minmax(0,1fr)] max-[899px]:pt-20 max-[899px]:pb-4 min-[900px]:pt-[68px]"
              : "gap-y-8 py-24",
          )}
        >
          <div>
            <h2 className="text-[clamp(30px,4.6vw,58px)] leading-[1.02] font-extrabold tracking-[-0.038em] text-balance max-[899px]:text-center">
              Обычно спрашивают
            </h2>
            {pinned && (
              <div className="mt-8 grid justify-items-start gap-1 max-[899px]:hidden">
                {questions.map((q, i) => (
                  <button
                    key={q}
                    type="button"
                    aria-current={i === chat.index ? "true" : undefined}
                    aria-label={`Показать ответ: ${q}`}
                    onClick={() => goTo(i)}
                    className={cn(
                      "cursor-pointer py-1.5 text-left text-[19px] font-semibold tracking-[-0.01em] transition-colors hover:text-brand-text",
                      i === chat.index ? "text-brand-text" : "text-brand-dim",
                    )}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div
            className={cn(
              "mx-auto w-full max-w-[390px] rounded-[42px] bg-[linear-gradient(150deg,#4a5178,#171b33_30%,#242a4c)] p-2.5 shadow-[0_50px_100px_rgba(0,0,0,0.7),inset_0_0_0_1.5px_rgba(255,255,255,0.25)] min-[900px]:rounded-[54px]",
              pinned
                ? "h-full max-h-[720px] max-[899px]:mt-4 max-[899px]:h-[calc(100%-16px)] min-[900px]:h-[calc(100svh-116px)] min-[900px]:max-h-[780px]"
                : "h-[640px]",
            )}
          >
            <div className="relative flex h-full flex-col overflow-hidden rounded-[33px] bg-[#0d1226] min-[900px]:rounded-[45px]">
              <div className="z-10 flex items-center gap-3 bg-[#171d38] px-5 pt-9 pb-3">
                <span className="absolute top-2.5 left-1/2 h-[22px] w-[92px] -translate-x-1/2 rounded-full bg-black" />
                <Face size={42} />
                <div className="min-w-0">
                  <b className="block leading-tight">{brand.name}</b>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "text-[13px]",
                      chat.typing ? "text-brand-accent" : "text-[#9aa1cc]",
                    )}
                  >
                    {chat.typing ? "печатает…" : "в сети"}
                  </span>
                </div>
              </div>

              <div
                // Прокручиваемый чат должен получать фокус, иначе с клавиатуры его не прочитать.
                tabIndex={pinned ? undefined : 0}
                className={cn(
                  "relative min-h-0 flex-1",
                  pinned ? "overflow-hidden" : "overflow-y-auto",
                )}
              >
                <div
                  className={cn(
                    "px-3 pb-3",
                    // Прижат к низу: новое сообщение выталкивает старые вверх.
                    pinned && "absolute inset-x-0 bottom-0",
                  )}
                >
                  {faq.map(({ q, a, app }, i) => (
                    <div key={q}>
                      <Bubble
                        mine
                        shown={i < chat.sent}
                        time={clock(4 + i * 2)}
                      >
                        {q}
                      </Bubble>
                      <Bubble shown={i < chat.answered} time={clock(5 + i * 2)}>
                        {app !== undefined && brand.id === "gamecrate"
                          ? `${a} ${app}`
                          : a}
                      </Bubble>
                    </div>
                  ))}
                  <Bubble shown={chat.typing}>
                    <span
                      aria-hidden="true"
                      className="flex h-5 items-center gap-1.5"
                    >
                      {[0, 1, 2].map((dot) => (
                        <i
                          key={dot}
                          className={cn(
                            "size-2 rounded-full bg-[#9aa1cc]",
                            chat.typing && "animate-bounce",
                          )}
                          style={{ animationDelay: `${dot * 140}ms` }}
                        />
                      ))}
                    </span>
                  </Bubble>
                </div>
              </div>

              <div
                aria-hidden="true"
                className="flex items-center gap-2.5 bg-[#171d38] px-3.5 pt-3 pb-6"
              >
                <span className="flex h-11 min-w-0 flex-1 items-center overflow-hidden rounded-full bg-[#0d1226] px-4 text-[15px] whitespace-nowrap">
                  {chat.draft === "" ? (
                    <span className="text-[#6d74a3]">Сообщение</span>
                  ) : (
                    <>
                      <span data-testid="faq-draft">{chat.draft}</span>
                      <i className="ml-px h-5 w-0.5 bg-brand-accent" />
                    </>
                  )}
                </span>
                <span
                  className={cn(
                    "grid size-11 shrink-0 place-items-center rounded-full transition-colors",
                    chat.draft === ""
                      ? "bg-[#222a4c] text-[#7f86b5]"
                      : "bg-brand-accent-2 text-brand-on-accent",
                  )}
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="size-5"
                    fill="currentColor"
                  >
                    <path d="M3 20.5 21.5 12 3 3.5v6.6L15 12 3 13.9z" />
                  </svg>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Белый круг: знак синий и на синем фоне чата терялся бы. */
function Face({ size }: { size: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-full bg-white"
      style={{ width: size, height: size }}
    >
      <BrandLogo iconOnly progress={1} height={size * 0.68} />
    </span>
  );
}

function Bubble({
  mine = false,
  shown,
  time,
  children,
}: {
  mine?: boolean;
  shown: boolean;
  time?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-shown={shown ? "" : undefined}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-400 ease-out motion-reduce:transition-none",
        shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            "flex items-end gap-2 pt-2.5 transition-transform duration-400 ease-out motion-reduce:transition-none",
            mine && "justify-end",
            !shown && (mine ? "translate-y-8" : "-translate-x-4"),
          )}
        >
          {!mine && <Face size={30} />}
          <div
            className={cn(
              "max-w-[80%] rounded-[18px] px-3.5 pt-2.5 pb-2 text-[15px] leading-[1.4]",
              mine
                ? "rounded-br-[5px] bg-brand-accent-2 text-brand-on-accent"
                : "rounded-bl-[5px] bg-[#222a4c] text-[#eef0ff]",
            )}
          >
            <span>{children}</span>
            {time !== undefined && (
              <span
                aria-hidden="true"
                className={cn(
                  "float-right mt-[5px] ml-3 text-[11px] tabular-nums",
                  mine ? "opacity-80" : "text-[#9aa1cc]",
                )}
              >
                {time}
                {mine && " ✓✓"}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
