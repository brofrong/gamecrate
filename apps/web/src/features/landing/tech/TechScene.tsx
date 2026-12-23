// Прокрутка ведёт кадр от видеокарты до ноутбука, в конце сцена принимает нажатия. Картинку
// рисует canvas, надписи и клавиши — DOM поверх него; их видимость меняем напрямую в стилях,
// чтобы не перерисовывать React на каждый кадр.
import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { readBrandPalette } from "@/shared/lib/brandColors";
import {
  type CanvasSize,
  type DrawFrame,
  useCanvasLoop,
} from "@/shared/lib/useCanvasLoop";
import { matchesMedia, useMediaQuery } from "@/shared/lib/useMediaQuery";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cn } from "@/shared/lib/utils";
import { techNotes } from "../data";
import { StreamVideo, streamPoster } from "@/shared/ui/StreamVideo";
import { createPaint } from "./drawHardware";
import {
  type Cursor,
  drawScene,
  type Picture,
  type Snapshot,
} from "./drawScene";
import {
  createFlow,
  pressKey,
  SCENE_KEYS,
  type SceneKey,
  stepFlow,
  stillFlow,
} from "./flow";
import { type SceneLayout, sceneLayout } from "./layout";
import { lerp, scenePhase, trackProgress } from "./timeline";

const SNAPSHOT = { width: 256, height: 144 };
const THUMB = { width: 768, height: 432 };
const HUD_EVERY_MS = 400;
/** На экране ноутбука уже этого три цифры не помещаются. */
const HUD_FULL_WIDTH = 220;
/** Пауза цикла (секция уходила с экрана): прокрутку не догоняем, а сразу ставим. */
const RESUME_MS = 250;

const canvasOf = ({ width, height }: { width: number; height: number }) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** Клавиша сцены по физической кнопке: на русской раскладке W — это «Ц». */
export const sceneKeyOf = (e: KeyboardEvent): SceneKey | undefined => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return undefined;
  if (
    e.target instanceof Element &&
    e.target.closest("input, textarea, select, [contenteditable]")
  )
    return undefined;
  return SCENE_KEYS.find((key) => e.code === `Key${key}`);
};

/** Цифры — иллюстрация в правдоподобных пределах, не замер. */
const sampleStats = () => ({
  fps: 59 + Math.round(Math.random()),
  latency: 12 + Math.round(Math.random() * 4),
  bitrate: 34 + Math.round(Math.random() * 6),
});

export function TechScene() {
  const still = usePrefersReducedMotion();
  // В низком окне закреплённая сцена не помещается вместе с заголовком.
  const short = useMediaQuery("(max-height: 559px)");
  const pinned = !still && !short;
  const trackRef = useRef<HTMLDivElement>(null);

  return (
    <section id="tech" className="relative">
      <h2 className="sr-only">GPU там. Игра здесь.</h2>
      <p className="sr-only">
        Каждая игра запускается в своём облаке на сервере с видеокартой. Готовые
        кадры летят тебе по сети, а нажатия летят обратно.
      </p>
      <div ref={trackRef} className={pinned ? "h-[480vh]" : undefined}>
        <Stage
          key={pinned ? "pinned" : "flat"}
          trackRef={trackRef}
          pinned={pinned}
          still={still}
        />
      </div>
      <div className="mx-auto grid max-w-[1180px] gap-[18px] px-7 pt-10 pb-[60px] min-[860px]:grid-cols-3">
        {techNotes.map((n) => (
          <div key={n.title} className="border-l-2 border-brand-cyan/40 pl-4">
            <b className="mb-1.5 block text-[15px]">{n.title}</b>
            <span className="text-sm leading-normal text-brand-muted">
              {n.text}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Stage({
  trackRef,
  pinned,
  still,
}: {
  trackRef: RefObject<HTMLDivElement | null>;
  pinned: boolean;
  still: boolean;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<HTMLDivElement>(null);
  const noteRef = useRef<HTMLSpanElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const captionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const stepRefs = useRef<Array<HTMLElement | null>>([]);
  const [hd] = useState(() => matchesMedia("(min-width: 860px)"));
  const [layout, setLayout] = useState<SceneLayout>();
  const [stats, setStats] = useState(sampleStats);
  const [pressed, setPressed] = useState<SceneKey>();
  const [poster, setPoster] = useState<HTMLImageElement>();
  const posterRef = useRef<HTMLImageElement>(undefined);
  posterRef.current = poster;

  // Палитра витрины читается один раз при монтировании.
  const [scene] = useState(() => ({
    paint: createPaint(readBrandPalette()),
    flow: createFlow<Snapshot>(),
    pool: [] as Snapshot[],
    thumb: canvasOf(THUMB),
    layout: undefined as SceneLayout | undefined,
    cursor: undefined as Cursor,
    progress: 0,
    last: -Infinity,
    fan: 0,
    live: false,
    hudAt: 0,
  }));

  const picture = useCallback((): Picture | undefined => {
    const video = videoRef.current;
    if (video && video.readyState >= 2 && video.videoWidth > 0)
      return {
        image: video,
        width: video.videoWidth,
        height: video.videoHeight,
      };
    const image = posterRef.current;
    return image && { image, width: image.width, height: image.height };
  }, []);

  const snapshot = useCallback((): Snapshot => {
    const canvas = scene.pool.pop() ?? canvasOf(SNAPSHOT);
    const source = picture();
    if (source)
      canvas
        .getContext("2d")
        ?.drawImage(source.image, 0, 0, SNAPSHOT.width, SNAPSHOT.height);
    return canvas;
  }, [scene, picture]);

  const flashKey = useCallback((key: SceneKey) => {
    setPressed(key);
    setTimeout(() => setPressed((k) => (k === key ? undefined : k)), 150);
  }, []);

  const measure = useCallback(
    ({ width, height }: CanvasSize) => {
      const top = Math.max(
        0,
        ...captionRefs.current.map((el) =>
          el ? el.offsetTop + el.offsetHeight + 18 : 0,
        ),
      );
      scene.layout = sceneLayout({ width, height, top });
      setLayout(scene.layout);
    },
    [scene],
  );

  const draw = useCallback<DrawFrame>(
    (ctx, size, now) => {
      if (
        scene.layout?.width !== size.width ||
        scene.layout.height !== size.height
      )
        measure(size);
      if (!scene.layout) return;

      const gap = now - scene.last;
      scene.last = now;
      const dt = Math.min(0.05, Math.max(0, gap / 1000));
      const track = trackRef.current;
      const goal =
        pinned && track
          ? trackProgress(
              track.getBoundingClientRect().top,
              track.offsetHeight,
              size.height,
            )
          : 1;
      const settled = gap > RESUME_MS || Math.abs(goal - scene.progress) < 5e-4;
      scene.progress = settled
        ? goal
        : lerp(scene.progress, goal, 1 - Math.exp(-dt * 9));
      const phase = scenePhase(scene.progress);
      scene.live = phase.live && !still;

      if (still) {
        for (const f of scene.flow.frames) scene.pool.push(f.image);
        scene.flow = stillFlow(snapshot);
      } else {
        stepFlow(scene.flow, dt, now, {
          live: phase.live,
          snapshot,
          release: (image) => scene.pool.push(image),
          onAutoPress: flashKey,
        });
        scene.fan += dt * (5 + scene.flow.heat * 16);
      }

      const source = picture();
      if (source && phase.gather < 1)
        scene.thumb
          .getContext("2d")
          ?.drawImage(source.image, 0, 0, THUMB.width, THUMB.height);
      drawScene(ctx, scene.paint, {
        layout: scene.layout,
        phase,
        time: still ? 1500 : now,
        fan: scene.fan,
        flow: scene.flow,
        picture: source,
        thumb: source && scene.thumb,
        cursor: scene.cursor,
      });

      const show = (el: HTMLElement | null | undefined, opacity: number) => {
        if (!el) return;
        el.style.opacity = String(opacity);
        // Невидимые клавиши не должны получать фокус.
        el.style.visibility = opacity > 0 ? "visible" : "hidden";
      };
      phase.captions.forEach((v, i) => show(captionRefs.current[i], v));
      show(controlsRef.current, phase.controls);
      show(noteRef.current, still ? 1 : phase.note);
      show(hintRef.current, phase.controls);
      phase.steps.forEach((v, i) => {
        const el = stepRefs.current[i];
        if (el) el.style.transform = `scaleY(${v})`;
      });
      if (scene.live && now > scene.hudAt) {
        scene.hudAt = now + HUD_EVERY_MS;
        setStats(sampleStats());
      }
    },
    [scene, pinned, still, trackRef, measure, picture, snapshot, flashKey],
  );
  useCanvasLoop(canvasRef, draw, { maxRatio: 2, slowFrameMs: 24 });

  useEffect(() => {
    const image = new Image();
    image.onload = () => setPoster(image);
    image.src = streamPoster(hd);
  }, [hd]);
  // Без движения цикл рисует один раз — до загрузки постера и появления подписей; повторяем сами.
  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (still && ctx && layout) draw(ctx, layout, performance.now());
  }, [still, draw, layout, poster]);
  // Высота надписей меняется, когда вместо системного шрифта приходит Inter.
  useEffect(() => {
    let mounted = true;
    void document.fonts?.ready.then(() => {
      if (mounted && scene.layout) measure(scene.layout);
    });
    return () => {
      mounted = false;
    };
  }, [scene, measure]);

  const press = useCallback(
    (key: SceneKey) => {
      if (scene.live && pressKey(scene.flow, key, performance.now()))
        flashKey(key);
    },
    [scene, flashKey],
  );
  useEffect(() => {
    if (still) return;
    const onKey = (e: KeyboardEvent) => {
      const key = sceneKeyOf(e);
      const box = stageRef.current?.getBoundingClientRect();
      if (key && box && box.bottom > 0 && box.top < window.innerHeight)
        press(key);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [still, press]);

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    // Палец прокручивает страницу, а не водит по кадрам.
    if (e.pointerType === "touch") return;
    const box = e.currentTarget.getBoundingClientRect();
    scene.cursor = { x: e.clientX - box.left, y: e.clientY - box.top };
  };

  const caption = (i: number, title: ReactNode, text: ReactNode) => (
    <div
      ref={(el) => {
        captionRefs.current[i] = el;
      }}
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute inset-x-0 mx-auto max-w-[1240px] px-7",
        pinned ? "top-[clamp(76px,11svh,108px)]" : "top-24",
      )}
      // До первого кадра (и без canvas) видна последняя надпись — она же заголовок секции.
      style={i < 2 ? { opacity: 0, visibility: "hidden" } : undefined}
    >
      <div className="mb-2.5 text-[clamp(31px,4.8vw,62px)] leading-[1.02] font-extrabold tracking-[-0.038em]">
        {title}
      </div>
      <p className="max-w-[620px] text-[17px] leading-[1.5] text-balance text-brand-muted">
        {text}
      </p>
    </div>
  );

  return (
    <div
      ref={stageRef}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        scene.cursor = undefined;
      }}
      className={cn(
        "overflow-hidden",
        pinned
          ? "sticky top-0 h-svh"
          : "relative h-[760px] min-[640px]:h-[720px]",
      )}
    >
      {/* Источник кадров для canvas: `display: none` остановил бы воспроизведение. Размером во всю
          сцену: играет, пока видно его самого, и точка в углу замерла бы раньше сцены. */}
      <StreamVideo
        videoRef={videoRef}
        hd={hd}
        className="pointer-events-none absolute inset-0 opacity-0"
      />
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="absolute inset-0 block size-full"
      />
      {caption(
        0,
        "GPU там.",
        "Кадр рождается в облаке: у игры свой Steam и своя доля видеокарты.",
      )}
      {caption(
        1,
        "Между ними миллисекунды.",
        "По сети идёт видеопоток, а не сама игра. Серверы в России, поэтому путь короткий.",
      )}
      {caption(
        2,
        <>
          GPU там. <span className="text-gradient">Игра здесь.</span>
        </>,
        <span className="grid *:[grid-area:1/1]">
          <span ref={noteRef}>
            Готовые кадры летят из облака к тебе, твои нажатия летят обратно.
          </span>
          {!still && (
            <span ref={hintRef} style={{ opacity: 0, visibility: "hidden" }}>
              Нажми клавишу: она улетит в облако и вернётся готовым кадром.
            </span>
          )}
        </span>,
      )}
      {layout && (
        <div
          ref={controlsRef}
          className="pointer-events-none absolute inset-0"
          style={{ opacity: 0, visibility: "hidden" }}
        >
          <div
            aria-hidden="true"
            className="absolute flex gap-3.5 rounded-lg bg-black/70 px-2.5 py-1 font-mono text-xs font-bold whitespace-nowrap tabular-nums"
            style={{ left: layout.hud[0], top: layout.hud[1] }}
          >
            <span className="text-brand-ok">{stats.fps} FPS</span>
            <span className="text-brand-accent">{stats.latency} ms</span>
            {layout.laptop.w >= HUD_FULL_WIDTH && (
              <span className="text-brand-warn">{stats.bitrate} Mbps</span>
            )}
          </div>
          {layout.inputLabel && (
            <span
              aria-hidden="true"
              className="absolute text-sm font-semibold whitespace-nowrap text-brand-muted"
              style={{ left: layout.inputLabel[0], top: layout.inputLabel[1] }}
            >
              ← Твои нажатия
            </span>
          )}
          {!still && (
            <div
              className="absolute flex items-center justify-center gap-2"
              style={{
                left: layout.keys.x,
                top: layout.keys.y,
                width: layout.keys.w,
              }}
            >
              {!layout.narrow && (
                <span
                  aria-hidden="true"
                  className="mr-1.5 text-sm text-brand-muted"
                >
                  Нажми
                </span>
              )}
              {SCENE_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-label={`Отправить ${key} в облако`}
                  onClick={() => press(key)}
                  className={cn(
                    "pointer-events-auto size-[46px] shrink-0 cursor-pointer touch-manipulation rounded-[10px] border border-b-4 border-white/20 bg-brand-card font-bold select-none",
                    pressed === key &&
                      "translate-y-[3px] border-b bg-brand-accent-2 text-brand-on-accent",
                  )}
                >
                  {key}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {pinned && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 grid -translate-y-1/2 gap-2"
        >
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="h-10 w-1 overflow-hidden rounded-full bg-white/20"
            >
              <i
                ref={(el) => {
                  stepRefs.current[i] = el;
                }}
                className="block size-full origin-top bg-brand-accent"
                style={{ transform: "scaleY(0)" }}
              />
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
