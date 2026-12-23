// «Комната игр»: телефон сканирует QR — в тёмной комнате загораются обложки — выбранная
// раскрывается в игру на весь блок. Идёт сама, пока блок на экране; обложку и шаг можно нажать.
// При reduced motion таймеров нет: клик по шагу показывает финальный кадр его фазы.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CHOSEN_DELAY_MS,
  type DemoCue,
  type DemoPhase,
  FINAL_CUE,
  nextPhase,
  PHASE_CUES,
  PHASE_DURATION_MS,
} from "@/features/landing/howItWorksTimeline";
import { matchesMedia } from "@/shared/lib/useMediaQuery";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cn } from "@/shared/lib/utils";
import { coverUrl, steps } from "./data";
import { GameScreen } from "./room/GameScreen";
import { AUTOPLAY_ORDER, type RoomGame, roomGames } from "./room/games";
import {
  coverTransform,
  gameAngle,
  lightDelayMs,
  roomCovers,
} from "./room/layout";
import { Phone } from "./room/Phone";

const FIRST_GAME = AUTOPLAY_ORDER[0] as number;
const nextGame = (game: number): number =>
  AUTOPLAY_ORDER[
    (AUTOPLAY_ORDER.indexOf(game) + 1) % AUTOPLAY_ORDER.length
  ] as number;

export function HowItWorks() {
  const reduced = usePrefersReducedMotion();
  const [hd] = useState(() => matchesMedia("(min-width: 860px)"));
  const sectionRef = useRef<HTMLElement>(null);
  const coverRefs = useRef<Array<HTMLElement | null>>([]);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  const [phase, setPhase] = useState<DemoPhase>(reduced ? 2 : 0);
  const [cues, setCues] = useState<ReadonlySet<DemoCue>>(
    () => new Set(reduced ? ["playing"] : []),
  );
  const [run, setRun] = useState(0);
  const [gameIndex, setGameIndex] = useState(FIRST_GAME);
  /** Обложку нажал посетитель: ждать расписания не нужно. */
  const [chosen, setChosen] = useState(false);
  const [played, setPlayed] = useState(false);
  const game = roomGames[gameIndex] as RoomGame;

  const show = useCallback(
    (p: DemoPhase) => {
      setPhase(p);
      setCues(new Set(reduced ? [FINAL_CUE[p]] : []));
      setChosen(false);
      if (p === 2) setPlayed(true);
      setRun((n) => n + 1);
    },
    [reduced],
  );
  const addCue = useCallback(
    (cue: DemoCue) => setCues((prev) => new Set(prev).add(cue)),
    [],
  );

  useEffect(() => {
    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((e) => e.isIntersecting)),
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || reduced) return;
    const timers = chosen
      ? []
      : PHASE_CUES[phase].map(({ at, cue }) =>
          setTimeout(() => addCue(cue), at),
        );
    timers.push(
      setTimeout(
        () => {
          // Игру меняем не сразу после показа: иначе ролик пропал бы, пока экран ещё гаснет.
          if (phase === 0 && played) setGameIndex(nextGame);
          show(nextPhase(phase));
        },
        chosen ? CHOSEN_DELAY_MS : PHASE_DURATION_MS[phase],
      ),
    );
    return () => timers.forEach(clearTimeout);
  }, [visible, reduced, phase, run, chosen, played, show, addCue]);

  const choose = (index: number) => {
    setGameIndex(index);
    if (reduced) {
      show(2);
      return;
    }
    setCues(new Set(["aim", "pick"]));
    setChosen(true);
  };

  const openFrom = () => {
    const from = coverRefs.current[gameIndex]?.getBoundingClientRect();
    const box = sectionRef.current?.getBoundingClientRect();
    if (!from || !box) return undefined;
    const edges = [
      from.top - box.top,
      box.right - from.right,
      box.bottom - from.bottom,
      from.left - box.left,
    ].map((v) => `${Math.max(0, v).toFixed(0)}px`);
    return `inset(${edges.join(" ")} round 12px)`;
  };

  const lit = phase > 0;
  const aimed = phase === 2 || cues.has("aim") || cues.has("pick");
  const picked = phase === 2 || cues.has("pick");

  return (
    <section
      id="how"
      ref={sectionRef}
      // Не `overflow-hidden`: такой блок браузер прокручивает внутри, когда фокус попадает на
      // обложку у края, и вся сцена съезжает.
      className="relative h-[clamp(660px,94svh,940px)] overflow-clip"
    >
      {/* Картинка гаснет к краям блока, чтобы не было шва с соседними. */}
      <div className="absolute inset-0 [mask-image:linear-gradient(transparent,#000_13%,#000_80%,transparent)]">
        <div
          className={cn(
            "absolute inset-0 [perspective:900px]",
            // Прячем, когда игра уже закрыла комнату: полсотни обложек зря нагружают видеокарту.
            phase === 2 && "invisible transition-[visibility] delay-1000",
          )}
        >
          <div
            className="absolute top-[47%] left-1/2 transition-transform duration-[2200ms] ease-[cubic-bezier(.5,0,.2,1)] [transform-style:preserve-3d] motion-reduce:transition-none"
            style={{
              transform: `translateZ(520px) rotateY(${aimed ? gameAngle(gameIndex) : 0}deg)`,
            }}
          >
            {roomCovers.map((cover) => {
              const playable =
                cover.game === undefined ? undefined : roomGames[cover.game];
              const hot = picked && cover.game === gameIndex;
              const className = cn(
                "group absolute -mt-[132px] -ml-[88px] block h-[264px] w-[176px] overflow-hidden rounded-[10px] bg-brand-card transition-[opacity,box-shadow] duration-500 [backface-visibility:hidden]",
                lit ? "opacity-100" : "opacity-15",
                playable &&
                  "cursor-pointer hover:shadow-[0_0_0_4px_var(--brand-accent)] focus-visible:shadow-[0_0_0_4px_var(--brand-accent)] focus-visible:outline-none",
                hot &&
                  "shadow-[0_0_0_4px_var(--brand-accent),0_0_60px_var(--brand-accent)]",
              );
              const style = {
                transform: coverTransform(cover),
                transitionDelay:
                  phase === 1 && !aimed ? `${lightDelayMs(cover)}ms` : "0ms",
              };
              const image = (
                <img
                  src={playable?.cover ?? coverUrl(cover.appId)}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  className="block size-full object-cover"
                />
              );
              const key = `${cover.column}-${cover.row}`;
              if (!playable || cover.game === undefined)
                return (
                  <div
                    key={key}
                    aria-hidden="true"
                    className={className}
                    style={style}
                  >
                    {image}
                  </div>
                );
              const index = cover.game;
              return (
                <button
                  key={key}
                  type="button"
                  ref={(el) => {
                    coverRefs.current[index] = el;
                  }}
                  disabled={phase !== 1}
                  aria-label={`Запустить ${playable.name}`}
                  onClick={() => choose(index)}
                  className={className}
                  style={style}
                >
                  {image}
                  <span className="absolute top-2 left-2 rounded bg-brand-ok px-2 py-0.5 text-[11px] font-bold text-[#04140c]">
                    ОК
                  </span>
                  <b
                    className={cn(
                      "absolute inset-x-2.5 bottom-2.5 translate-y-2.5 rounded-[10px] bg-brand-gradient py-2.5 text-center text-sm text-brand-on-accent opacity-0 transition-[opacity,transform] duration-300 group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100",
                      hot && "translate-y-0 opacity-100",
                    )}
                  >
                    Играть
                  </b>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pointer-events-none absolute inset-0 [perspective:1200px]">
          <div
            aria-hidden={phase !== 0}
            className={cn(
              "absolute top-[47%] left-1/2 -mt-[215px] -ml-[105px] transition-[transform,opacity] duration-800 ease-[cubic-bezier(.5,0,.4,1)] motion-reduce:transition-none",
              phase === 0
                ? "[transform:rotateY(-14deg)_rotateX(6deg)] max-[699px]:[transform:scale(.82)]"
                : "opacity-0 [transform:translateY(560px)_rotateX(30deg)]",
            )}
          >
            <Phone linked={cues.has("linked") || phase > 0} still={reduced} />
          </div>
        </div>

        <GameScreen
          game={game}
          hd={hd}
          open={phase === 2}
          load={phase > 0 || played}
          playing={visible}
          still={reduced}
          openFrom={openFrom}
          onPlaying={() => addCue("playing")}
        />
      </div>

      {/* Подложка под текст шагов и заголовок; над игрой она слабее, чтобы не тушить картинку. */}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(0deg,var(--brand-bg)_19%,color-mix(in_srgb,var(--brand-bg)_60%,transparent)_27%,transparent_38%)]" />
      <div
        className={cn(
          "pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,var(--brand-bg)_12%,color-mix(in_srgb,var(--brand-bg)_80%,transparent)_23%,transparent_38%)] transition-opacity duration-800",
          phase === 2 && "opacity-45",
        )}
      />

      <div className="pointer-events-none absolute inset-0 mx-auto flex max-w-[1180px] flex-col justify-between px-4 pt-[84px] pb-11 sm:px-7">
        <div>
          <div className="mb-3.5 text-xs font-bold tracking-[0.16em] text-brand-cyan uppercase">
            Как это работает
          </div>
          <h2 className="text-[clamp(30px,4vw,50px)] leading-[1.05] font-extrabold tracking-[-0.035em]">
            Три шага до игры
          </h2>
          <div
            className={cn(
              "mt-4 w-max rounded-lg bg-black/60 px-2.5 py-1.5 font-mono text-xs font-bold text-brand-ok transition-opacity duration-400",
              phase !== 2 && "opacity-0",
            )}
            aria-hidden={phase !== 2}
          >
            {cues.has("playing") ? "● 60 FPS · 14 ms" : "Запускаем игру…"}
          </div>
        </div>

        <div>
          <div className="pointer-events-auto grid grid-cols-3 gap-3 min-[700px]:gap-7">
            {steps.map((step, i) => {
              const active = phase === i;
              return (
                <button
                  key={step.title}
                  type="button"
                  aria-pressed={active}
                  data-active={active ? "" : undefined}
                  onClick={() => show(i as DemoPhase)}
                  className={cn(
                    "relative flex cursor-pointer flex-col justify-start rounded-sm pt-4 text-left transition-opacity duration-400 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-cyan",
                    !active && "opacity-60",
                  )}
                >
                  <span className="absolute inset-x-0 top-0 h-1 overflow-hidden rounded-full bg-white/15">
                    {active && (
                      <i
                        key={`${run}-${visible}`}
                        className={cn(
                          "block h-full bg-brand-gradient",
                          reduced ? "w-full" : "w-0",
                        )}
                        style={
                          reduced || !visible
                            ? undefined
                            : {
                                animation: `gc-fill ${PHASE_DURATION_MS[phase]}ms linear forwards`,
                              }
                        }
                      />
                    )}
                  </span>
                  <h3 className="text-[15px] leading-tight font-bold tracking-[-0.02em] min-[700px]:text-xl">
                    {step.title}
                  </h3>
                  <span className="mt-1.5 hidden text-[15px] leading-normal text-[#c3c7e6] min-[700px]:block">
                    {step.text}
                  </span>
                </button>
              );
            })}
          </div>
          {/* На телефоне в три колонки текст не помещается: показываем только у текущего шага. */}
          <p className="mt-3 min-h-[63px] text-sm leading-normal text-[#c3c7e6] min-[700px]:hidden">
            {steps[phase]?.text}
          </p>
        </div>
      </div>
    </section>
  );
}
