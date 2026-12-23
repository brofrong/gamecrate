// Обои сессии (что видно в трансляции, пока нет окна игры): три слоя 1920×1080 для
// images/session/wallpaper/cg-wallpaper.c. Запуск: `bun run session-wallpaper`, нужен Google Chrome
// (путь — в CHROME): resvg не читает woff2, а надпись набрана Inter.
//
//   wallpaper.png      — неподвижная картинка;
//   wallpaper-lit.png  — она же, но контейнеры вокруг светящегося горят в полную силу;
//   wallpaper-map.png  — какому из них принадлежит пиксель: яркость номер × MAP_STEP, 0 — ничей.
//
// Картинка без имени и логотипа: образ сессии один на все витрины. Надпись крупная, потому что экран
// загрузки показывает трансляцию и миниатюрой шириной 340 px.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CHROME =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1920;
const HEIGHT = 1080;
/** Как в picture.c. */
const MAP_STEP = 24;

const outDir = new URL("../../../images/session/wallpaper/", import.meta.url);
const interUrl = (subset: string) =>
  new URL(
    `../node_modules/@fontsource-variable/inter/files/inter-${subset}-wght-normal.woff2`,
    import.meta.url,
  ).href;

type Point = readonly [number, number];
type Iso = (x: number, y: number, z: number) => Point;

/** Та же изометрия, что у граней логотипа: x — вправо вниз, y — влево вниз, z — вверх. */
const iso =
  (cx: number, cy: number): Iso =>
  (x, y, z) => [cx + (x - y) * 0.866, cy + (x + y) * 0.5 - z];

const points = (list: ReadonlyArray<Point>) =>
  list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

type Box = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
  readonly d: number;
  readonly h: number;
};

const faces = (p: Iso, { x, y, z, w, d, h }: Box) => ({
  top: points([
    p(x, y, z + h),
    p(x + w, y, z + h),
    p(x + w, y + d, z + h),
    p(x, y + d, z + h),
  ]),
  left: points([
    p(x, y + d, z + h),
    p(x + w, y + d, z + h),
    p(x + w, y + d, z),
    p(x, y + d, z),
  ]),
  right: points([
    p(x + w, y, z + h),
    p(x + w, y + d, z + h),
    p(x + w, y + d, z),
    p(x + w, y, z),
  ]),
});

const page = (body: string) => `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: url("${interUrl("latin")}"); font-weight: 100 900; }
@font-face { font-family: Inter; src: url("${interUrl("cyrillic")}"); font-weight: 100 900; unicode-range: U+0400-045F; }
* { margin: 0 }
body { overflow: hidden }
svg { display: block; font-family: Inter }
</style><svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
${body}
</svg>`;

const CENTER = 2;

/** Соседи светящегося контейнера [ряд, колонка] по часовой стрелке от дальнего: круг огонька. */
const RING: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [1, 2],
  [1, 3],
  [2, 3],
  [3, 3],
  [3, 2],
  [3, 1],
  [2, 1],
];

type Layer = "still" | "lit" | "map";

const yard = (layer: Layer) => {
  const p = iso(1330, 330);
  const cell = 132;
  const size = 112;
  const boxes: string[] = [];
  for (let row = -10; row <= 9; row++) {
    for (let col = -10; col <= 9; col++) {
      const center = row === CENTER && col === CENTER;
      const light = RING.findIndex(([r, c]) => r === row && c === col) + 1;
      const noise = Math.abs(Math.sin(row * 12.9898 + col * 78.233) * 43758.5);
      // Соседи спереди ниже, иначе закрывают светящийся ящик.
      const front = row >= 2 && col >= 2 && row <= 4 && col <= 4;
      const h = center ? 190 : 30 + (noise % 1) * (front ? 18 : 104);
      const b = faces(p, {
        x: col * cell,
        y: row * cell,
        z: 0,
        w: size,
        d: size,
        h,
      });
      if (layer === "map") {
        const v = light * MAP_STEP;
        // Обводка забирает в карту и сглаженный край, иначе на нём останется тёмная кайма.
        const stroke = light > 0 ? ` stroke="rgb(${v},${v},${v})"` : "";
        for (const face of [b.top, b.left, b.right]) {
          boxes.push(
            `<polygon points="${face}" fill="rgb(${v},${v},${v})"${stroke} stroke-width="2"/>`,
          );
        }
        continue;
      }
      if (center) {
        boxes.push(
          `<g filter="url(#blur40)" opacity=".85"><polygon points="${b.top}" fill="#3cc2ff"/><polygon points="${b.left}" fill="#3a6cff"/><polygon points="${b.right}" fill="#5b2fff"/></g>`,
          `<polygon points="${b.top}" fill="#8fdcff"/><polygon points="${b.left}" fill="#3a86ff"/><polygon points="${b.right}" fill="#5b3dff"/>`,
        );
        continue;
      }
      if (layer === "lit" && light > 0) {
        boxes.push(
          `<polygon points="${b.top}" fill="#4f9dff"/><polygon points="${b.left}" fill="#2456d6"/><polygon points="${b.right}" fill="#4330c9"/>`,
        );
        continue;
      }
      const distance = Math.hypot(row - CENTER, col - CENTER);
      const o = 0.16 + Math.max(0, 1 - distance / 4.6) * 0.84;
      boxes.push(
        `<g><polygon points="${b.top}" fill="#070a18"/><polygon points="${b.left}" fill="#060814"/><polygon points="${b.right}" fill="#060814"/>` +
          `<g opacity="${o.toFixed(2)}"><polygon points="${b.top}" fill="#1a2866"/><polygon points="${b.left}" fill="#101a48"/><polygon points="${b.right}" fill="#120f3d"/>` +
          `<polygon points="${b.top}" fill="none" stroke="#4d74ff" stroke-opacity=".4" stroke-width="1.5"/></g></g>`,
      );
    }
  }
  if (layer === "map") {
    return page(
      `<rect width="${WIDTH}" height="${HEIGHT}"/><g shape-rendering="crispEdges">${boxes.join("\n")}</g>`,
    );
  }
  return page(`
  <defs>
    <linearGradient id="shade" x1="0" y1="0" x2="1" y2="0"><stop offset=".36" stop-color="#05060f"/><stop offset=".66" stop-color="#05060f" stop-opacity="0"/></linearGradient>
    <filter id="blur40" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="40"/></filter>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#05060f"/>
  ${boxes.join("\n")}
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#shade)"/>
  <text x="130" y="530" font-size="124" font-weight="800" letter-spacing="-4.5" fill="#f3f4ff"><tspan x="130">Игра</tspan><tspan x="130" dy="128">загружается</tspan></text>
  <text x="136" y="744" font-size="38" font-weight="500" fill="#8b90b8">Она откроется здесь сама</text>`);
};

const files: Record<string, Layer> = {
  "wallpaper.png": "still",
  "wallpaper-lit.png": "lit",
  "wallpaper-map.png": "map",
};

const work = await mkdtemp(join(tmpdir(), "cg-wallpaper-"));
try {
  for (const [name, layer] of Object.entries(files)) {
    const source = join(work, `${layer}.html`);
    const target = fileURLToPath(new URL(name, outDir));
    await rm(target, { force: true });
    await Bun.write(source, yard(layer));
    // Код выхода не показатель: на загруженном Mac Chrome иногда падает на закрытии, уже записав файл.
    await Bun.$`${CHROME} --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --force-device-scale-factor=1 --window-size=${WIDTH},${HEIGHT} --virtual-time-budget=3000 --user-data-dir=${join(work, layer)} --screenshot=${target} ${Bun.pathToFileURL(source).href}`
      .quiet()
      .nothrow();
    if (!(await Bun.file(target).exists())) throw new Error(`Chrome: ${name}`);
    console.log(`${name}  ${(Bun.file(target).size / 1024).toFixed(0)} KB`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
