// Обои сессии (что видно в трансляции, пока нет окна игры): варианты 1920×1080 в
// images/session/wallpaper/variants/. Запуск: `bun run session-wallpaper`, нужен Google Chrome
// (путь — в CHROME): resvg не читает woff2, а надпись набрана Inter.
// В образ идёт только images/session/wallpaper/wallpaper.png — копия выбранного варианта.
//
// На картинке нет спиннера и полосы: неподвижные, они выглядят как зависание. Надпись крупная,
// потому что экран загрузки показывает трансляцию и миниатюрой шириной 340 px.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Logo, type LogoProps } from "../src/shared/brand/Logo";

const CHROME =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1920;
const HEIGHT = 1080;

const outDir = new URL(
  "../../../images/session/wallpaper/variants/",
  import.meta.url,
);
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

/** Рёбра жёсткости контейнера: вертикальные полосы на двух видимых гранях. */
const ribs = (p: Iso, b: Box, count: number, inset: number) => {
  const lines: string[] = [];
  for (let i = 1; i < count; i++) {
    const t = i / count;
    const left = [
      p(b.x + b.w * t, b.y + b.d, b.z + b.h - inset),
      p(b.x + b.w * t, b.y + b.d, b.z + inset),
    ];
    const right = [
      p(b.x + b.w, b.y + b.d * t, b.z + b.h - inset),
      p(b.x + b.w, b.y + b.d * t, b.z + inset),
    ];
    lines.push(`<polyline points="${points(left)}"/>`);
    lines.push(`<polyline points="${points(right)}"/>`);
  }
  return lines.join("");
};

const page = (body: string) => `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: url("${interUrl("latin")}"); font-weight: 100 900; }
@font-face { font-family: Inter; src: url("${interUrl("cyrillic")}"); font-weight: 100 900; unicode-range: U+0400-045F; }
* { margin: 0 }
body { background: #05060f; overflow: hidden }
svg { display: block; font-family: Inter }
</style><svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
<defs>
  <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#3cc2ff"/><stop offset=".5" stop-color="#3a6cff"/><stop offset="1" stop-color="#5b2fff"/>
  </linearGradient>
  <radialGradient id="glow"><stop offset="0" stop-color="#3a6cff" stop-opacity=".42"/><stop offset=".45" stop-color="#4a45ff" stop-opacity=".14"/><stop offset="1" stop-color="#5b2fff" stop-opacity="0"/></radialGradient>
  <filter id="blur40" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="40"/></filter>
  <filter id="blur14" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="14"/></filter>
</defs>
<rect width="${WIDTH}" height="${HEIGHT}" fill="#05060f"/>
${body}
</svg>`;

/** Ящик приоткрылся, изнутри свет. Без имени и букв — подходит любой витрине. */
const crate = () => {
  const p = iso(960, 400);
  const size = 290;
  const s = -size / 2;
  const body: Box = { x: s, y: s, z: -150, w: size, d: size, h: 210 };
  const lid: Box = { x: s, y: s, z: 118, w: size, d: size, h: 42 };
  const b = faces(p, body);
  const l = faces(p, lid);
  const mouth = body.z + body.h;
  // Щель под крышкой: видны две передние стенки света.
  const gap = faces(p, { ...body, z: mouth, h: lid.z - mouth });
  return page(`
  <defs>
    <linearGradient id="topFace" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#25367c"/><stop offset="1" stop-color="#1a1d57"/></linearGradient>
    <linearGradient id="leftFace" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1c3277"/><stop offset="1" stop-color="#0b1130"/></linearGradient>
    <linearGradient id="rightFace" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#241f74"/><stop offset="1" stop-color="#0b0b28"/></linearGradient>
    <linearGradient id="lightL" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#3cc2ff"/><stop offset="1" stop-color="#d9f3ff"/></linearGradient>
    <linearGradient id="lightR" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#d9f3ff"/><stop offset="1" stop-color="#6a58ff"/></linearGradient>
  </defs>
  <ellipse cx="960" cy="420" rx="900" ry="560" fill="url(#glow)"/>
  <ellipse cx="960" cy="640" rx="330" ry="80" fill="#2a4bd8" opacity=".35" filter="url(#blur40)"/>
  <g filter="url(#blur40)" opacity=".9"><polygon points="${gap.left}" fill="#3cc2ff"/><polygon points="${gap.right}" fill="#5b4bff"/></g>
  <polygon points="${b.left}" fill="url(#leftFace)"/><polygon points="${b.right}" fill="url(#rightFace)"/>
  <g stroke="#05060f" stroke-opacity=".5" stroke-width="7" stroke-linecap="round">${ribs(p, body, 7, 34)}</g>
  <polygon points="${gap.left}" fill="url(#lightL)"/><polygon points="${gap.right}" fill="url(#lightR)"/>
  <polygon points="${l.left}" fill="#1b2f78"/><polygon points="${l.right}" fill="#231d70"/><polygon points="${l.top}" fill="url(#topFace)"/>
  <g fill="none" stroke-width="2.5" stroke-linejoin="round">
    <polygon points="${l.top}" stroke="#5f8dff" stroke-opacity=".75"/>
    <polygon points="${b.left}" stroke="#3cc2ff" stroke-opacity=".3"/><polygon points="${b.right}" stroke="#6a58ff" stroke-opacity=".3"/>
  </g>
  <text x="960" y="862" text-anchor="middle" font-size="84" font-weight="700" letter-spacing="-2" fill="#f3f4ff">Игра загружается</text>
  <text x="960" y="930" text-anchor="middle" font-size="34" font-weight="500" fill="#8b90b8">Она откроется здесь сама</text>`);
};

/** Двор контейнеров, один уже светится. Тоже без имени. */
const yard = () => {
  const p = iso(1330, 330);
  const cell = 132;
  const size = 112;
  const boxes: string[] = [];
  for (let row = -10; row <= 9; row++) {
    for (let col = -10; col <= 9; col++) {
      const lit = row === 2 && col === 2;
      const noise = Math.abs(Math.sin(row * 12.9898 + col * 78.233) * 43758.5);
      // Соседи спереди ниже, иначе закрывают светящийся ящик.
      const front = row >= 2 && col >= 2 && row <= 4 && col <= 4;
      const h = lit ? 190 : 30 + (noise % 1) * (front ? 18 : 104);
      const b = faces(p, {
        x: col * cell,
        y: row * cell,
        z: 0,
        w: size,
        d: size,
        h,
      });
      const distance = Math.hypot(row - 2, col - 2);
      const near = Math.max(0, 1 - distance / 4.6);
      if (lit) {
        boxes.push(
          `<g filter="url(#blur40)" opacity=".85"><polygon points="${b.top}" fill="#3cc2ff"/><polygon points="${b.left}" fill="#3a6cff"/><polygon points="${b.right}" fill="#5b2fff"/></g>`,
          `<polygon points="${b.top}" fill="#8fdcff"/><polygon points="${b.left}" fill="#3a86ff"/><polygon points="${b.right}" fill="#5b3dff"/>`,
        );
        continue;
      }
      const o = 0.16 + near * 0.84;
      boxes.push(
        `<g><polygon points="${b.top}" fill="#070a18"/><polygon points="${b.left}" fill="#060814"/><polygon points="${b.right}" fill="#060814"/>` +
          `<g opacity="${o.toFixed(2)}"><polygon points="${b.top}" fill="#1a2866"/><polygon points="${b.left}" fill="#101a48"/><polygon points="${b.right}" fill="#120f3d"/>` +
          `<polygon points="${b.top}" fill="none" stroke="#4d74ff" stroke-opacity=".4" stroke-width="1.5"/></g></g>`,
      );
    }
  }
  return page(`
  <defs>
    <linearGradient id="shade" x1="0" y1="0" x2="1" y2="0"><stop offset=".36" stop-color="#05060f"/><stop offset=".66" stop-color="#05060f" stop-opacity="0"/></linearGradient>
  </defs>
  ${boxes.join("\n")}
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#shade)"/>
  <text x="130" y="530" font-size="124" font-weight="800" letter-spacing="-4.5" fill="#f3f4ff"><tspan x="130">Игра</tspan><tspan x="130" dy="128">загружается</tspan></text>
  <text x="136" y="744" font-size="38" font-weight="500" fill="#8b90b8">Она откроется здесь сама</text>`);
};

/** Ширины «ame»/«rate» (Inter 800, 96 px), измеренные в Chrome: без них «e» наезжает на «C». */
const METRICS = { ameWidth: 203.17, rateWidth: 188.36 };

const logoMarkup = (props: LogoProps) =>
  renderToStaticMarkup(<Logo metrics={METRICS} {...props} />).replaceAll(
    "var(--font-sans)",
    "Inter",
  );

/** Логотип GameCrate. Только для своей витрины: у партнёра это чужая марка. */
const logo = () =>
  page(`
  <ellipse cx="960" cy="430" rx="1000" ry="600" fill="url(#glow)"/>
  <foreignObject x="0" y="230" width="${WIDTH}" height="320"><div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;justify-content:center">${logoMarkup({ height: 300 })}</div></foreignObject>
  <text x="960" y="738" text-anchor="middle" font-size="84" font-weight="700" letter-spacing="-2" fill="#f3f4ff">Игра загружается</text>
  <text x="960" y="806" text-anchor="middle" font-size="34" font-weight="500" fill="#8b90b8">Она откроется здесь сама</text>`);

const work = await mkdtemp(join(tmpdir(), "cg-wallpaper-"));
try {
  for (const [name, html] of Object.entries({
    crate: crate(),
    yard: yard(),
    logo: logo(),
  })) {
    const source = join(work, `${name}.html`);
    const target = fileURLToPath(new URL(`${name}.png`, outDir));
    await Bun.write(source, html);
    await Bun.$`${CHROME} --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files --force-device-scale-factor=1 --window-size=${WIDTH},${HEIGHT} --virtual-time-budget=3000 --user-data-dir=${join(work, "profile")} --screenshot=${target} ${Bun.pathToFileURL(source).href}`.quiet();
    console.log(`${name}.png  ${(Bun.file(target).size / 1024).toFixed(0)} KB`);
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
