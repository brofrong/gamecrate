// Двигает сцену без рендеров React: на каждый кадр прокрутки пишет стили прямо в элементы.
import { type RefObject, useLayoutEffect, useRef } from "react";
import {
  type StageGeometry,
  type StageSizes,
  stageGeometry,
  stageSizes,
} from "@/features/library/stage/stageGeometry";
import { prefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";

export type StageRefs = {
  /** Место сцены в потоке. */
  readonly slot: RefObject<HTMLDivElement | null>;
  readonly frame: RefObject<HTMLDivElement | null>;
  readonly label: RefObject<HTMLDivElement | null>;
  readonly title: RefObject<HTMLDivElement | null>;
  readonly meta: RefObject<HTMLDivElement | null>;
  readonly value: RefObject<HTMLDivElement | null>;
  readonly open: RefObject<HTMLDivElement | null>;
  readonly stop: RefObject<HTMLDivElement | null>;
};

type Targets = { idle: number; strip: number; shown: number };

const DURATION_MS = 520;
/** Отступ прилипшей сцены от верха экрана и зазор под ней. */
const PIN = { phone: 8, desktop: 12 } as const;
const GAP = 12;
const COLUMN_GAP = 24;

const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function paint(
  refs: StageRefs,
  g: StageGeometry,
  lift: number,
  { full, phone }: StageSizes,
) {
  const frame = refs.frame.current;
  const slot = refs.slot.current;
  if (frame === null || slot === null) return;
  const { label, title, meta, value, open, stop } = g.items;
  slot.style.height = `${g.slot}px`;
  frame.style.height = `${g.height}px`;
  frame.style.transform = `translateY(${g.shift + lift}px)`;
  frame.style.visibility = g.height < 2 ? "hidden" : "visible";
  const vars: Record<string, string> = {
    "--stage-full": `${full}px`,
    "--stage-art-y": `${-g.progress * full * 0.3}px`,
    "--stage-tint": String(g.progress * 0.94),
    "--stage-tint-loading": String(lerp(0.86, 0.96, g.progress)),
    "--stage-scrim": String(lerp(1, 0.2, g.progress)),
    "--stage-scrim-loading": String(lerp(0.5, 0.15, g.progress)),
  };
  for (const [name, v] of Object.entries(vars))
    frame.style.setProperty(name, v);
  // Для полосы на телефоне: короткие подписи кнопок и таймер слева (CSS в `GameStage`).
  frame.dataset.phone = String(phone);
  frame.dataset.compact = String(phone && g.progress > 0.6);

  const text = (
    el: HTMLDivElement | null,
    t: { x: number; y: number; opacity: number; scale?: number },
  ) => {
    if (el === null) return;
    el.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.scale ?? 1})`;
    el.style.opacity = String(t.opacity);
    // Невидимое не должно ловить фокус и клики.
    el.style.visibility = t.opacity < 0.02 ? "hidden" : "visible";
  };
  text(refs.label.current, label);
  text(refs.title.current, title);
  if (refs.title.current !== null)
    refs.title.current.style.maxWidth = `${title.room / title.scale}px`;
  text(refs.meta.current, meta);
  // Поля сцены слева и справа одинаковые.
  if (refs.meta.current !== null)
    refs.meta.current.style.maxWidth = `calc(100% - ${meta.x * 2}px)`;
  text(refs.value.current, value);
  for (const [ref, b] of [
    [refs.open, open],
    [refs.stop, stop],
  ] as const) {
    text(ref.current, b);
    if (ref.current === null) continue;
    ref.current.style.width = `${b.width}px`;
    ref.current.style.height = `${b.height}px`;
    ref.current.style.fontSize = `${b.font}px`;
  }
}

/** Остаток скачка места сцены: гаснет за `DURATION_MS` с момента скачка. */
type Lift = { readonly from: number; readonly at: number };

const liftAt = ({ from, at }: Lift, time: number) =>
  from * (1 - ease(Math.min(1, Math.max(0, (time - at) / DURATION_MS))));

/**
 * `page` — ключ раздела. После его смены роутер в разные моменты меняет шапку над сценой и
 * возвращает прокрутку к началу; каждый такой скачок сцена проезжает, а не перепрыгивает.
 */
export function useStageMotion(
  refs: StageRefs,
  input: {
    readonly page: string;
    readonly target: Targets;
    readonly longStop: boolean;
    /** Меняется вместе с подписью и длиной таймера: от их ширины зависит место названия. */
    readonly label: string;
  },
) {
  const { page, target, longStop, label } = input;
  const now = useRef<Targets | null>(null);
  const lift = useRef<Lift>({ from: 0, at: 0 });
  /** Место сцены без `lift` и её сжатие в прошлом кадре. */
  const last = useRef<{ top: number; progress: number } | null>(null);
  const settleUntil = useRef(0);
  const lastPage = useRef(page);
  const frameId = useRef(0);
  const draw = useRef(() => {});

  draw.current = () => {
    const slot = refs.slot.current;
    const at = now.current;
    if (slot === null || at === null) return;
    const width = slot.clientWidth;
    if (width === 0) return;
    const sizes = stageSizes(width);
    const { strip } = sizes;
    const pin = sizes.phone ? PIN.phone : PIN.desktop;
    const natural = slot.getBoundingClientRect().top;
    const g = stageGeometry({
      width,
      labelWidth: refs.label.current?.offsetWidth ?? 0,
      valueWidth: refs.value.current?.offsetWidth ?? 0,
      longStop,
      natural,
      pin,
      ...at,
    });
    const time = performance.now();
    const top = Math.max(pin, natural) + g.shift;
    const jump = last.current === null ? 0 : last.current.top - top;
    if (time < settleUntil.current && Math.abs(jump) > 1)
      lift.current = { from: liftAt(lift.current, time) + jump, at: time };
    last.current = { top, progress: g.progress };
    // Отступы колонки (`gap-6`) вокруг места сцены: у скрытой их нет, под сценой он меньше.
    slot.style.marginBottom = `${-COLUMN_GAP * (1 - at.shown) - (10 - 6 * at.strip) * at.shown}px`;
    const holder = refs.frame.current?.parentElement;
    if (holder) holder.style.top = `${pin}px`;
    paint(refs, g, liftAt(lift.current, time), sizes);
    // Под чем прилипает поиск и сколько места держать под короткий список, чтобы сцена не
    // развернулась сама, когда фильтр его сузил.
    const pinned = at.shown > 0.5 && at.idle < 0.5;
    const root = slot.parentElement;
    root?.style.setProperty(
      "--stage-dock",
      `${pinned ? pin + strip + GAP : pin}px`,
    );
    root?.style.setProperty(
      "--stage-list-min",
      pinned ? `calc(100dvh - ${pin + strip + GAP}px)` : "0px",
    );
  };

  useLayoutEffect(() => {
    const onMove = () => draw.current();
    // `scroll` приходит до отрисовки кадра — свой requestAnimationFrame добавил бы отставание.
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onMove);
    if (refs.slot.current?.parentElement)
      observer?.observe(refs.slot.current.parentElement);
    return () => {
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
      observer?.disconnect();
    };
  }, [refs]);

  const { idle, strip, shown } = target;
  useLayoutEffect(() => {
    const from = now.current;
    const moved = lastPage.current !== page;
    lastPage.current = page;
    const to = { idle, strip, shown };
    if (from === null || prefersReducedMotion()) {
      now.current = to;
      draw.current();
      return;
    }
    const start = { ...from };
    if (from.shown < 0.01) {
      // Появляется сразу в нужном виде, растёт только высота.
      start.idle = idle;
      start.strip = strip;
    } else if (moved && last.current !== null) {
      // Уже сжатая прокруткой сцена начинает с полосы, а не разворачивается заново.
      start.strip = Math.max(start.strip, last.current.progress);
      settleUntil.current = performance.now() + DURATION_MS;
    }
    const startedAt = performance.now();
    const step = () => {
      const time = performance.now();
      const t = Math.min(1, (time - startedAt) / DURATION_MS);
      const k = ease(t);
      now.current = {
        idle: lerp(start.idle, to.idle, k),
        strip: lerp(start.strip, to.strip, k),
        shown: lerp(start.shown, to.shown, k),
      };
      draw.current();
      if (t < 1 || time - lift.current.at < DURATION_MS)
        frameId.current = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(frameId.current);
  }, [idle, strip, shown, page]);

  // Текст сменился — перемерить подпись.
  useLayoutEffect(() => draw.current(), [label, longStop]);
}
