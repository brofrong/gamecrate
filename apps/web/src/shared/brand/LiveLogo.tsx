// Знак GC, который изредка оживает сам и приоткрывается под курсором. Кадры пишутся прямо в
// атрибуты SVG, мимо React; между анимациями кадров нет вовсе — ждёт один таймер.
import { useEffect, useId, useRef } from "react";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { cubeFrame } from "./logo-cube";
import {
  BOX_HEIGHT,
  C_POINTS,
  G_POINTS,
  MARK_WIDTH,
  matrixString,
  type Point,
  polygonPath,
} from "./logo-geometry";
import {
  IDLE,
  type IdleId,
  idleDeck,
  type LogoPose,
  MAX_PIXELS,
  type PartPose,
  REST,
  withHover,
} from "./logo-motion";
import { LogoGradients } from "./LogoGradients";

const FIRST_PAUSE = [18_000, 36_000] as const;
const PAUSE = [75_000, 180_000] as const;
const randomPause = (first: boolean): number => {
  const [min, max] = first ? FIRST_PAUSE : PAUSE;
  return min + Math.random() * (max - min);
};

const G_PATH = polygonPath(G_POINTS);
const C_PATH = polygonPath(C_POINTS);
const PIXEL_SIZE = 17;
const PIXEL_COLORS = ["#3cc2ff", "#ffffff", "#8f7bff", "#7fdcff"];

const pointsString = (points: ReadonlyArray<Point>): string =>
  points.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
const partTransform = ({ x, y, rotate }: PartPose): string =>
  `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${rotate.toFixed(2)} 100 60)`;

const REST_FRAME = cubeFrame(0);

/** Одноцветный силуэт знака — для вспышки и цветных копий. */
function Silhouette({ fill, layer }: { fill: string; layer: string }) {
  return (
    <g data-layer={layer} fill={fill} opacity={0}>
      {REST_FRAME.edges.map(
        ({ points, opacity }, i) =>
          opacity > 0 && <polygon key={i} points={pointsString(points)} />,
      )}
      {REST_FRAME.faces.map(
        ({ transform, visible }, i) =>
          visible && (
            <path
              key={i}
              d={i % 2 ? C_PATH : G_PATH}
              transform={matrixString(transform)}
            />
          ),
      )}
    </g>
  );
}

const painter = (svg: SVGSVGElement) => {
  const layer = (name: string) =>
    svg.querySelector(`[data-layer="${name}"]`) as SVGGElement;
  const body = layer("body");
  const roof = layer("roof");
  const glow = layer("glow");
  const flash = layer("flash");
  const cyan = layer("cyan");
  const pink = layer("pink");
  const faces = [...layer("faces").children];
  const edges = [...roof.children];
  const pixels = [...layer("pixels").children];

  return (pose: LogoPose) => {
    const { faces: faceFrames, edges: edgeFrames } = cubeFrame(pose.yaw);
    // Сплющивание и наклон — вокруг нижней вершины куба: она стоит на месте.
    body.setAttribute(
      "transform",
      `translate(100 ${(210 + pose.y).toFixed(2)}) rotate(${pose.tilt.toFixed(2)}) scale(${(1 + pose.squash * 0.7).toFixed(4)} ${(1 - pose.squash).toFixed(4)}) translate(-100 -210)`,
    );
    roof.setAttribute("transform", partTransform(pose.roof));
    roof.setAttribute("opacity", pose.roof.opacity.toFixed(3));
    edgeFrames.forEach(({ points, opacity }, i) => {
      edges[i]?.setAttribute("points", pointsString(points));
      edges[i]?.setAttribute("opacity", opacity.toFixed(3));
    });
    faceFrames.forEach(({ transform, visible }, i) => {
      const part = i % 2 ? pose.c : pose.g;
      faces[i]?.setAttribute(
        "transform",
        `${partTransform(part)} ${matrixString(transform)}`,
      );
      faces[i]?.setAttribute(
        "opacity",
        visible ? part.opacity.toFixed(3) : "0",
      );
    });
    glow.setAttribute("opacity", pose.glow.toFixed(3));
    flash.setAttribute("opacity", pose.flash.toFixed(3));
    for (const [copy, shift] of [
      [cyan, -pose.split],
      [pink, pose.split],
    ] as const) {
      copy.setAttribute("opacity", pose.split > 0 ? "0.75" : "0");
      copy.setAttribute("transform", `translate(${shift} 0)`);
    }
    pixels.forEach((el, i) => {
      const pixel = pose.pixels[i];
      el.setAttribute("opacity", pixel ? pixel.opacity.toFixed(3) : "0");
      if (!pixel) return;
      el.setAttribute("x", (pixel.x - PIXEL_SIZE / 2).toFixed(2));
      el.setAttribute("y", (pixel.y - PIXEL_SIZE / 2).toFixed(2));
    });
  };
};

export type LiveLogoProps = {
  height?: number;
  /** aria-label. */
  title?: string;
  /** Пауза до следующей анимации, мс. */
  pause?: (first: boolean) => number;
  /** Какую анимацию играть; по умолчанию — колода из всех пяти. */
  pick?: () => IdleId;
};

export function LiveLogo({
  height = 36,
  title = "GameCrate",
  pause = randomPause,
  pick,
}: LiveLogoProps) {
  const id = useId();
  const markId = `${id}-mark`;
  const gId = `${id}-g`;
  const cId = `${id}-c`;
  const glowId = `${id}-glow`;
  const svgRef = useRef<SVGSVGElement>(null);
  const schedule = useRef({ pause, pick });
  schedule.current = { pause, pick };
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || reduced) return;
    const paint = painter(svg);
    const deck = idleDeck();
    let idle: { id: IdleId; start: number } | undefined;
    let hovered = false;
    let amount = 0;
    let velocity = 0;
    let frame = 0;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const wait = (first = false) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Во вкладке на фоне и на телефоне (панель скрыта) играть не для кого.
        if (document.hidden || hovered || svg.checkVisibility?.() === false) {
          wait();
          return;
        }
        idle = {
          id: (schedule.current.pick ?? deck)(),
          start: performance.now(),
        };
        run();
      }, schedule.current.pause(first));
    };

    const tick = (now: number) => {
      // После фоновой вкладки шаг огромный — пружина от него улетела бы.
      const dt = Math.min(0.032, Math.max(0, (now - last) / 1000));
      last = now;
      const target = hovered ? 1 : 0;
      velocity += ((target - amount) * 260 - velocity * 17) * dt;
      amount += velocity * dt;
      if (!hovered && Math.abs(amount) < 0.002 && Math.abs(velocity) < 0.02) {
        amount = 0;
        velocity = 0;
      }

      let pose = REST;
      if (idle) {
        const { duration, pose: at } = IDLE[idle.id];
        const t = (now - idle.start) / duration;
        if (t < 1) pose = at(Math.max(0, t));
        else {
          idle = undefined;
          wait();
        }
      }
      paint(withHover(pose, amount, now / 1000));
      frame = idle || hovered || amount !== 0 ? requestAnimationFrame(tick) : 0;
    };
    const run = () => {
      if (frame !== 0) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };

    const enter = (event: PointerEvent) => {
      // У пальца нет «ушёл с кнопки»: крышка осталась бы открытой.
      if (event.pointerType === "touch") return;
      hovered = true;
      run();
    };
    const leave = () => {
      hovered = false;
    };
    svg.addEventListener("pointerenter", enter);
    svg.addEventListener("pointerleave", leave);
    wait(true);
    return () => {
      svg.removeEventListener("pointerenter", enter);
      svg.removeEventListener("pointerleave", leave);
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      paint(REST);
    };
  }, [reduced]);

  return (
    <svg
      ref={svgRef}
      role="img"
      aria-label={title}
      viewBox={`0 0 ${MARK_WIDTH} ${BOX_HEIGHT}`}
      height={height}
      width={(MARK_WIDTH * height) / BOX_HEIGHT}
      // Крышка и пиксели вылетают за рамку знака.
      style={{ display: "block", overflow: "visible" }}
    >
      <defs>
        <LogoGradients markId={markId} gId={gId} cId={cId} />
        <radialGradient id={glowId}>
          <stop offset="0" stopColor="#e6fbff" />
          <stop offset="0.45" stopColor="#5fd0ff" stopOpacity={0.8} />
          <stop offset="1" stopColor="#3a6cff" stopOpacity={0} />
        </radialGradient>
      </defs>
      <g data-layer="body">
        <ellipse
          data-layer="glow"
          cx={100}
          cy={58}
          rx={84}
          ry={52}
          fill={`url(#${glowId})`}
          opacity={0}
        />
        <g data-layer="pixels">
          {Array.from({ length: MAX_PIXELS }, (_, i) => (
            <rect
              key={i}
              width={PIXEL_SIZE}
              height={PIXEL_SIZE}
              fill={PIXEL_COLORS[i % PIXEL_COLORS.length]}
              opacity={0}
            />
          ))}
        </g>
        <g data-layer="faces">
          {REST_FRAME.faces.map(({ transform, visible }, i) => (
            <path
              key={i}
              d={i % 2 ? C_PATH : G_PATH}
              fill={`url(#${i % 2 ? cId : gId})`}
              transform={matrixString(transform)}
              opacity={visible ? 1 : 0}
            />
          ))}
        </g>
        <g data-layer="roof" fill={`url(#${markId})`}>
          {REST_FRAME.edges.map(({ points, opacity }, i) => (
            <polygon key={i} points={pointsString(points)} opacity={opacity} />
          ))}
        </g>
        <g style={{ mixBlendMode: "screen" }}>
          <Silhouette layer="cyan" fill="#00e5ff" />
          <Silhouette layer="pink" fill="#ff2e88" />
        </g>
        <Silhouette layer="flash" fill="#ffffff" />
      </g>
    </svg>
  );
}
