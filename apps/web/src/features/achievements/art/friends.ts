import { cube, floor } from "./kit";
import type { Art } from "./kit";

/** Кубик с глазами и ножками; `extra` рисуется поверх в его координатах. */
const hero = (t: string, a: string, b: string, c: string, extra = "") =>
  `<g transform="${t}"><path d="M-8 10v14M8 10v14" stroke="#26315f" stroke-width="5" stroke-linecap="round"/>${cube("", a, b, c)}<circle cx="-7" cy="1" r="4" fill="#fff"/><circle cx="7" cy="1" r="4" fill="#fff"/><circle cx="-6" cy="1.5" r="2.2" fill="#160f2b"/><circle cx="8" cy="1.5" r="2.2" fill="#160f2b"/>${extra}</g>`;

/** Кисть сверху: пальцы вверх, рукав вниз. `x` = -1 — большой палец слева. */
const hand = (t: string, skin: string, sleeve: string, cuff: string) =>
  `<g transform="${t}"><path d="M-10 26h20v30h-20z" fill="${sleeve}"/><path d="M-7.5 4v-13M-2.5 4v-17M2.5 4v-17M7.5 4v-12M8 14l8-9" stroke="${skin}" stroke-width="4.4" stroke-linecap="round"/><path d="M-9.7 2h19.4v14c0 6-2 8-4 12h-11c-2-4-4.4-6-4.4-12z" fill="${skin}"/><path d="M-11 24h22v7h-22z" fill="${cuff}"/></g>`;

/** Нога вверх из точки (`x`, `y`): наклон `r`, длина `l`, кроссовок подошвой вверх, носком наружу. */
const leg = (
  x: number,
  y: number,
  r: number,
  l: number,
  pants: string,
  shoe: string,
) =>
  `<g transform="translate(${x} ${y}) rotate(${r})${r < 0 ? " scale(-1 1)" : ""}"><path d="M-4 ${-l}h8v9h-8z" fill="#ffcf9e"/><path d="M-6 ${6 - l}H6V0H-6z" fill="${pants}"/><path d="M-6 ${-l}v-13h25c2 5 0 8-4 8.5-5 .5-9 1.5-9 4.5z" fill="${shoe}"/><path d="M-6 ${-l - 14}h25" stroke="#f3f4ff" stroke-width="5" stroke-linecap="round"/></g>`;

/** Три ряда клавиш-долек: `n` штук в ряду от `x`, высота `h`. */
const keys = (x: number, n: number, h: number) =>
  [0, 1, 2]
    .map((r) =>
      Array.from(
        { length: n },
        (_, c) => `M${x + c * 12.5} ${24 + r * 12}h10v${h}h-10z`,
      ).join(""),
    )
    .join("");

/** Тапочек-пёсик сверху, носком к зрителю; `eye` — правый глаз. */
const puppy = (t: string, eye: string) =>
  `<g transform="${t}"><path d="M0-48c15 0 22 10 22 25 0 10 2 18 2 30 0 24-9 39-24 39S-24 31-24 7c0-12 2-20 2-30 0-15 7-25 22-25z" fill="#ffb04a"/><path d="M0-48c15 0 22 10 22 25 0 10 2 18 2 30 0 24-9 39-24 39z" fill="#e07f24"/><path d="M0-41c10 0 15 7 15 18 0 9 2 16 2 27h-34c0-11 2-18 2-27 0-11 5-18 15-18z" fill="#fff0d0"/><path d="M0-35c6 0 9 4 9 10s-3 11-9 11-9-5-9-11 3-10 9-10z" fill="#f2cf9c"/><path d="M-17 4c2-18 32-18 34 0z" fill="#5a2418"/><path d="M-20 4C-10-4 10-4 20 4v12h-40z" fill="#ffb04a"/><path d="M0-2C8-2 15 0 20 4v12H0z" fill="#e07f24"/><path d="M-15 1c-10-2-14 8-13 18 1 9 9 11 11 3 1-7 1-14 5-19z" fill="#8a3f1e"/><path d="M15 1c10-2 14 8 13 18-1 9-9 11-11 3-1-7-1-14-5-19z" fill="#6a2c14"/><circle cx="-8" cy="13" r="4" fill="#26315f"/>${eye}<path d="M-4 33h8v5c0 5-8 5-8 0z" fill="#ff5a7e"/><path d="M0 20c8 0 13 4 13 9 0 7-10 8-13 4-3 4-13 3-13-4 0-5 5-9 13-9z" fill="#fff"/><path d="M-6 21c0-4 12-4 12 0 0 3-4 6-6 6s-6-3-6-6z" fill="#26315f"/></g>`;

/** Улыбка кубика на передней грани. */
const GRIN = '<path d="M-5 8c2 6 9 6 11 0z" fill="#160f2b"/>';

/** Кулак костяшками вправо, рука уходит влево вниз. */
const fist = (t: string, c: string) =>
  `<g transform="${t}"><path d="M-20 14L-6 3" stroke="#26315f" stroke-width="8" stroke-linecap="round"/><path d="M-10-5c0-5 3-8 8-8h6c3 0 5 1 5 3 3 1 3 4 2 6 2 2 2 5 0 6 1 3 0 5-3 6 0 3-2 4-5 4h-6c-4 0-7-3-7-7z" fill="${c}" stroke="#26315f" stroke-width="2.6"/><path d="M3-5h7M3 1h7M3 7h5M-9-2c5-2 8 0 7 4" fill="none" stroke="#26315f" stroke-width="2.4" stroke-linecap="round"/></g>`;

export const friends = {
  "open-door": {
    bg: [
      "#241c50",
      "#56459c",
      '<path d="M0 128h160v48H0z" fill="#1c1540"/><path d="M52 38h58v90H52z" fill="#6fe0ff"/><path d="M92 38h18v90H92z" fill="#c4f8ff"/><path d="M78 128h31l42 48H66z" fill="#7ce6ff" opacity=".6"/>',
    ],
    o: `<path d="M14 92V-6h74v98h-8V2H22v90z" fill="#f3e3c8"/><path d="M50-6h38v98h-8V2H50z" fill="#cfb795"/>${hero("translate(64 67) scale(.9)", "#ffe08a", "#ffb03a", "#e07a1c")}<path d="M22 2l24-10v112L22 92z" fill="#ff6a4c"/><path d="M46-8l5 2v106l-5 4z" fill="#a82c3c"/><path d="M27 12l14-5v34l-14 3zM27 52l14 1v36l-14-6z" fill="#d8463c"/><path d="M27 12l14-5v5l-14 5zM27 52l14 1v4l-14-1z" fill="#a82c3c"/><circle cx="43" cy="48" r="5" fill="#ffd166"/>`,
  },
  "not-alone": {
    bg: [
      "#4a1650",
      "#a83a72",
      '<path d="M26 34h108v68H26z" fill="#1c1238"/><path d="M31 39h98v58H31z" fill="#5fd8ff"/><path d="M31 97V80l22-16 22 20 16-12 38 22v3z" fill="#2fb87a"/><circle cx="106" cy="56" r="9" fill="#fff3a8"/>' +
        floor("#3a1040", "#541a58"),
    ],
    o: `<path d="M10 74c0-16 8-20 20-20s20 4 20 20zM50 74c0-16 8-20 20-20s20 4 20 20z" fill="#1d1747"/><circle cx="30" cy="40" r="14" fill="#1d1747"/><path d="M14 42c-2-24 34-24 32 0" fill="none" stroke="#ff5a6e" stroke-width="4"/><path d="M11 36h7v13h-7zM42 36h7v13h-7z" fill="#ff5a6e"/><circle cx="70" cy="40" r="14" fill="#1d1747"/><circle cx="74" cy="22" r="7" fill="#1d1747"/><path d="M4 66c0-6 4-8 8-8h36l2 3 2-3h36c4 0 8 2 8 8v30H4z" fill="#ffb03a"/><path d="M50 61l2-3h36c4 0 8 2 8 8v30H50z" fill="#e8892a"/><path d="M50 61v32" stroke="#b85c14" stroke-width="3"/><path d="M-10 74c0-12 18-12 18 0v24h-18z" fill="#ffc860"/><path d="M92 74c0-12 18-12 18 0v24H92z" fill="#c96a1c"/><path d="M8 90h84v8H8z" fill="#b85c14"/>`,
  },
  "full-sofa": {
    bg: ["#ffb52e", "#fff0b0", floor("#d98a2a", "#f0a540")],
    o: `<path d="M4 88l-4 12M96 88l4 12" stroke="#6b3a1c" stroke-width="7" stroke-linecap="round"/><path d="M4 46c0-10 6-12 14-12 20 0 22 12 32 12s12-12 32-12c8 0 14 2 14 12v36H4z" fill="#26a592"/><path d="M50 46c10 0 12-12 32-12 8 0 14 2 14 12v36H50z" fill="#1b8478"/>${leg(26, 68, -32, 32, "#3a5cf0", "#ff4f68")}${leg(36, 74, -14, 50, "#2a45c8", "#ff4f68")}${leg(46, 76, -3, 72, "#e04a86", "#5b3fd6")}${leg(55, 76, 4, 60, "#b8306e", "#5b3fd6")}${leg(65, 74, 16, 44, "#5f3fc0", "#ff7a2e")}${leg(75, 68, 32, 30, "#4a2f9a", "#ff7a2e")}<path d="M2 58c20 0 28 16 48 16s28-16 48-16v26c-16 0-28 14-48 14S18 84 2 84z" fill="#4fdcc0"/><path d="M50 74c20 0 28-16 48-16v26c-16 0-28 14-48 14z" fill="#2fb8a0"/><path d="M8 66c14 2 24 15 42 15s28-13 42-15" fill="none" stroke="#1b8478" stroke-width="2.5" stroke-linecap="round"/><path d="M-10 56c0-12 18-12 18 0v34H-4c-4 0-6-2-6-6z" fill="#7af0d8"/><path d="M92 56c0-12 18-12 18 0v28c0 4-2 6-6 6H92z" fill="#1b8478"/>`,
  },
  stadium: {
    bg: [
      "#3fa8ff",
      "#e6f6ff",
      '<path d="M80 90L30 10h22zM80 90l50-80h-22zM80 90L0 74V50zM80 90l80-16V50z" fill="#fff" opacity=".3"/>' +
        floor("#3f9a58", "#5cba6e"),
    ],
    o: `<path d="M2 36V8M28 24V-4M72 24V-4M98 36V8" stroke="#26315f" stroke-width="3.5"/><path d="M2 8l16 5.5L2 19zM28-4l16 5.5L28 7z" fill="#ff4f68"/><path d="M72-4l16 5.5L72 7zM98 8l14 5.5L98 19z" fill="#ffc83d"/><path d="M-10 50h120v22c0 30-120 30-120 0z" fill="#ff8a4c"/><path d="M50 50h60v22c0 15-30 22-60 22z" fill="#d95a34"/><path d="M2 86v-7c0-6 8-4 8 2v7zM20 91v-7c0-6 9-5 9 1v7zM45 94v-7c0-6 10-6 10 0v7zM71 92v-7c0-6 9-7 9-1v7zM90 88v-7c0-6 8-8 8-2v7z" fill="#8a2f2a"/><ellipse cx="50" cy="50" rx="60" ry="31" fill="#fff0d8"/><ellipse cx="50" cy="50" rx="55" ry="27" fill="#3b3fa8"/><ellipse cx="50" cy="55" rx="42" ry="19" fill="#5560d8"/><ellipse cx="50" cy="60" rx="31" ry="12" fill="#3ddc97"/>${[
      [
        "#ffd166",
        [
          [0, 42],
          [14, 33],
          [86, 33],
          [100, 42],
          [4, 60],
          [28, 73],
          [60, 75],
          [88, 67],
        ],
      ],
      [
        "#ff6a80",
        [
          [7, 38],
          [21, 30],
          [79, 30],
          [93, 38],
          [13, 67],
          [36, 75],
          [68, 74],
          [95, 60],
        ],
      ],
      [
        "#fff",
        [
          [-1, 52],
          [101, 52],
          [20, 70],
          [52, 76],
          [76, 71],
          [12, 46],
          [88, 46],
        ],
      ],
    ]
      .map(
        ([c, p]) =>
          `<g fill="${c}">${(p as number[][]).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.3"/>`).join("")}</g>`,
      )
      .join(
        "",
      )}<path d="M44 52h12v8h9v5H35v-5h9z" fill="#1c1a45"/><path d="M22 12h56v42H22z" fill="#1c1a45"/><path d="M27 17h46v32H27z" fill="#7ce6ff"/><path d="M50 17h23v32H50z" fill="#4fc0f5"/><path d="M43 23l18 10-18 10z" fill="#fff"/>`,
  },
  "spare-keyboard": {
    bg: [
      "#ff7fa8",
      "#ffd9c2",
      '<g fill="#fff" opacity=".35"><circle cx="40" cy="58" r="12"/><circle cx="118" cy="122" r="16"/></g>',
    ],
    o: `<g transform="translate(5 3) scale(.91)"><path d="M10 24C4 6 24 10 22-10" fill="none" stroke="#4a2214" stroke-width="5" stroke-linecap="round"/><g transform="rotate(10 20 50)"><path d="M-8 24h50l6 9-7 9 7 10-7 9 5 9-4 8H-8c-3 0-5-2-5-5V29c0-3 2-5 5-5z" fill="#4a2214"/><path d="M-8 20h50l6 9-7 9 7 10-7 9 5 9-4 6H-8c-3 0-5-2-5-5V25c0-3 2-5 5-5z" fill="#8a4a2a"/><path d="${keys(-9, 4, 10)}M-9 60h12v10H-9zM6 60h33l2 6-1 4H6z" fill="#5a2c18"/><path d="${keys(-9, 4, 7)}M-9 60h12v7H-9zM6 60h33l2 6v1H6z" fill="#c07a4a"/><g fill="#4a2214" font-family="Inter,sans-serif" font-size="7.5" font-weight="800"><text x="-7 4 18.5 31" y="30">QWER</text><text x="-7 6 18 31" y="42">ASDF</text><text x="-7 6 18 31" y="54">ZXCV</text></g></g><g transform="rotate(-10 80 50)"><path d="M108 24H60l-6 7 7 10-6 9 7 10-6 9 4 9h48c3 0 5-2 5-5V29c0-3-2-5-5-5z" fill="#33160c"/><path d="M108 20H60l-6 7 7 10-6 9 7 10-6 9 4 7h48c3 0 5-2 5-5V25c0-3-2-5-5-5z" fill="#6f3820"/><path d="${keys(65, 3, 10)}M64 60h22v10H63l-1-4z" fill="#42200f"/><path d="${keys(65, 3, 7)}M64 60h22v7H62v-1z" fill="#a0603a"/><path d="M92 16l6 8-5 8 6 9-6 9 6 9-5 8 4 9h15V16z" fill="#eef2ff"/><path d="M106 16h7v60h-9z" fill="#aab6e0"/></g></g><path d="M44 86l8-4 4 6-6 5zM60 80l6 2-4 5zM35 80l5 1-2 5z" fill="#6f3820"/>`,
  },
  "take-the-wheel": {
    bg: [
      "#37a868",
      "#d8f59a",
      '<path d="M0 100h160v76H0z" fill="#4fa84c"/><path d="M0 100h160v5H0z" fill="#7cc860"/>',
    ],
    o: `<path d="M46 38c-4 14 20 8 18 24" fill="none" stroke="#e0344e" stroke-width="5" stroke-linecap="round"/><g transform="translate(44 76) rotate(66)"><path d="M-20-8c0-14 8-24 20-24s20 10 20 24v16c0 16-8 26-20 26S-20 24-20 8z" transform="translate(4 -2)" fill="#5a6cb8"/><path d="M-20-8c0-14 8-24 20-24s20 10 20 24v16c0 16-8 26-20 26S-20 24-20 8z" fill="#fff"/><path d="M0-32c12 0 20 10 20 24v16c0 16-8 26-20 26z" fill="#c9d2f5"/><path d="M0-32v24" stroke="#26315f" stroke-width="2.5"/><rect x="-4.5" y="-27" width="9" height="15" rx="4.5" fill="#26315f"/><path d="M0-23v7" stroke="#3cc2ff" stroke-width="4" stroke-linecap="round"/><path d="M-20-6h40v7h-40z" fill="#e0344e"/><circle cx="12" cy="6" r="6" fill="#ffd166"/><circle cx="0" cy="18" r="4" fill="#3cc2ff"/></g><path d="M-12 8h26v24h-26z" fill="#5b6cff"/><path d="M12 5h8v29h-8z" fill="#3a44c0"/><path d="M40 10c-4-20 26-20 26-4 0 10-12 12-22 8" fill="none" stroke="#e0344e" stroke-width="5"/><path d="M20 8h14c8 0 12 4 12 10v12c0 4-3 6-8 6H20z" fill="#ffcf9e"/><path d="M34 13h13M33 20h15M33 27h14M34 33h10" stroke="#ffcf9e" stroke-width="6" stroke-linecap="round"/><path d="M34 16.5h14M34 23.5h14M34 30h12" stroke="#d98a5a" stroke-width="2"/><path d="M100 26h14v26h-14z" fill="#ffb03a"/><path d="M93 24h8v30h-8z" fill="#d97a1c"/><path d="M88 33l-8-10M82 36L67 29M82 39l-20-4M82 42l-20 0M82 45l-16 4" stroke="#b8733f" stroke-width="5.5" stroke-linecap="round"/><path d="M93 30h-6c-6 0-10 4-10 9 0 7 6 10 16 10z" fill="#b8733f"/><path d="M93 40v9c-8 0-13-2-15-6 5 1 11 0 15-3z" fill="#96582c"/>`,
  },
  "split-screen": {
    bg: [
      "#d8304e",
      "#ffa07a",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".12"/>',
    ],
    o: `<g transform="translate(0 5)"><path d="M40 84h20v9h12v6H28v-6h12z" fill="#aab6e0"/><path d="M-4 30l44-8 10 40v24H4c-3 0-4-2-4-4z" fill="#26315f"/><path d="M104 30l-44-8-10 40v24h46c3 0 4-2 4-4z" fill="#171d45"/><path d="M3 35l32-6 10 34v16H6z" fill="#4fc8ff"/><path d="M4 60l14-12 27 24v7H6z" fill="#2f7ae0"/><path d="M97 35l-32-6-10 34v16h39z" fill="#ffd166"/><path d="M96 60L82 48 55 72v7h39z" fill="#f08a2a"/><circle cx="20" cy="41" r="5" fill="#fff"/><path d="M44 16l10-6 12 44-3 14z" fill="#f3f4ff"/><path d="M56 16l-10-6-12 44 3 14z" fill="#c3cdf0"/><path d="M56 16L38 66l-1-2 13-46z" fill="#fff"/><path d="M50 18L38 2M50 18L62 2" stroke="#5b3fd6" stroke-width="7"/><circle cx="34" cy="-3" r="9" fill="none" stroke="#7a5cf0" stroke-width="6"/><circle cx="66" cy="-3" r="9" fill="none" stroke="#5b3fd6" stroke-width="6"/><circle cx="50" cy="19" r="4" fill="#26315f"/></g>`,
  },
  "four-hands": {
    bg: [
      "#0b5a68",
      "#4fd8bc",
      '<path d="M80 60L20 0h30zM80 60l60-60h-30z" fill="#1a8a8a"/>',
    ],
    o: `<path d="M2 8h96v52H2z" fill="#4a2f8a"/><path d="M50 8h48v52H50z" fill="#35206a"/><path d="M-4 0h108v10H-4z" fill="#6a48b8"/><path d="M50 0h54v10H50z" fill="#4a2f8a"/><path d="M30 14h40v30H30z" fill="#fff4e0"/><path d="M50 14h20v30H50z" fill="#ecd6bb"/><path d="M38 34V22l10-2v12M54 34V22l10-2v12" stroke="#26315f" stroke-width="3" fill="none"/><path d="M35 35h1M45 33h1M51 35h1M61 33h1" stroke="#26315f" stroke-width="6.5" stroke-linecap="round"/><path d="M-10 42h120v32H-10z" fill="#f3f4ff"/><path d="M50 42h60v32H50z" fill="#d3daf5"/><path d="M-12 72h124v8H-12z" fill="#35206a"/>${[0, 1, 2, 3, 4, 5, 6, 7].map((i) => `<circle cx="${1.5 + i * 13.8}" cy="51" r="6.2" fill="${["#ff5a6e", "#ffc83d", "#2fc98a", "#3cb0ff"][i % 4]}"/>`).join("")}${hand("translate(9 70)", "#ffcf9e", "#ff5a6e", "#fff")}${hand("translate(37 74) scale(-1 1)", "#ffcf9e", "#ff5a6e", "#fff")}${hand("translate(63 74)", "#b8733f", "#ffd166", "#fff")}${hand("translate(91 70) scale(-1 1)", "#b8733f", "#ffd166", "#fff")}`,
  },
  slippers: {
    bg: [
      "#4456c8",
      "#7c90ff",
      '<path d="M44 8h72v56H44z" fill="#f3f4ff"/><path d="M51 8h58v56H51z" fill="#ffe27a"/><path d="M0 64h160v112H0z" fill="#2c7f96"/><path d="M0 100h160v4H0zM0 138h160v4H0z" fill="#216a80"/><path d="M51 64h58l38 112H13z" fill="#8fe0c8" opacity=".55"/><path d="M40 60h80v8H40z" fill="#26315f"/>',
    ],
    o: `${puppy("translate(23 55) rotate(-4) scale(1.05)", '<circle cx="8" cy="13" r="4" fill="#26315f"/>')}${puppy("translate(77 55) rotate(4) scale(1.05)", '<path d="M4 14c2-5 7-5 9 0" fill="none" stroke="#26315f" stroke-width="3" stroke-linecap="round"/>')}`,
  },
  "party-soul": {
    bg: [
      "#0c2238",
      "#2f7a5a",
      '<g fill="#fff"><circle cx="66" cy="38" r="1.8"/><circle cx="100" cy="34" r="2"/><circle cx="122" cy="58" r="1.8"/></g><path d="M16 128l18-50 18 50zM108 128l18-56 18 56z" fill="#124038"/>' +
        floor("#14352c", "#1f4c3c"),
    ],
    o: `<g transform="translate(9 10) scale(.88)"><path d="M50-10c4 16 24 34 22 60-2 26-42 26-44 0-1-12 6-18 8-28 4 3 6 6 7 10 6-8 8-24 7-42z" fill="#ff7a2e"/><path d="M50-10c4 16 24 34 22 60-1 13-12 20-22 20z" fill="#e8502a"/><path d="M52 22c2 10 12 14 11 29-1 16-25 16-26 1 0-8 5-10 6-17 3 2 4 4 5 6 3-5 4-12 4-19z" fill="#ffd166"/><path d="M50 46c5 5 7 8 6 13-1 6-12 6-13 0 0-5 5-7 7-13z" fill="#fff6d0"/><path d="M28 88l44-18M72 88L28 70" stroke="#7a4528" stroke-width="10" stroke-linecap="round"/></g>${hero("translate(12 62) scale(1.2)", "#a8ecff", "#4aa8ff", "#3a5ae0")}${hero("translate(90 62) scale(1.15)", "#ffb8d8", "#ff6aa8", "#c93a88", '<path d="M-3 9c2 5 8 4 9-1z" fill="#160f2b"/>')}<g transform="translate(20 80) rotate(20)"><path d="M-36-3h34v6h-34z" fill="#7a4528"/><path d="M-41-5h9v10h-9z" fill="#4a2814"/><circle cx="-4" r="8.5" fill="#ffc83d"/><circle cx="8" r="11.5" fill="#ffc83d"/><path d="M18-6a11.5 11.5 0 0 1-20 11.5l-4 2.5A8.5 8.5 0 0 0 2 6a11.5 11.5 0 0 0 16-12z" fill="#e08a1c"/><circle cx="2" r="4.5" fill="#4a2814"/></g><path d="M12 28V12l14-4v15" fill="none" stroke="#fff" stroke-width="3"/><circle cx="9" cy="28" r="4.2" fill="#fff"/><circle cx="23" cy="23" r="4.2" fill="#fff"/>`,
  },
  partner: {
    bg: [
      "#ff9a2e",
      "#ffd84a",
      '<path d="M80 92L30 0h26zM80 92l50-92h-26zM80 92L0 60V30zM80 92l80-32V30zM80 92L0 116V92zM80 92l80 24V92z" fill="#fff" opacity=".28"/><path transform="translate(24 20) scale(1.12)" d="M50 2l6 20 14-12-5 19 19-3-14 15 12 11-18 1 2 20-16-13-16 13 2-20-18-1 12-11-14-15 19 3-5-19 14 12z" fill="#fff"/>' +
        floor("#c8502a", "#e87038"),
    ],
    o: `${hero("translate(12 56) scale(1.45)", "#8fe8ff", "#2f8cff", "#3a48d8", GRIN)}${hero("translate(88 56) scale(-1.45 1.45)", "#ffb0c8", "#c4286e", "#ff4f86", GRIN)}${fist("translate(39 60) rotate(-10)", "#c8f4ff")}${fist("translate(61 60) scale(-1 1) rotate(-10)", "#ffd9e4")}`,
  },
  sleepover: {
    bg: [
      "#2c1d6e",
      "#8a6ae0",
      '<path d="M102 50h30v36h-30z" fill="#120d3c"/><circle cx="118" cy="66" r="7" fill="#ffe7a0"/>' +
        floor("#432a86", "#5f3fae"),
    ],
    o: `<path d="M-20-6Q20 0 50-2q30-2 70-10" fill="none" stroke="#ffe3b0" stroke-width="3.5"/><path d="M-8 90l-3 8M1 92l-2 8M10 92l-1 8M108 90l3 8M99 92l2 8M90 92l1 8" stroke="#ffe3b0" stroke-width="4" stroke-linecap="round"/><path d="M50-4Q26 50-10 92h120Q74 50 50-4z" fill="#f2495c"/><path d="M50-4q24 54 60 96H50z" fill="#c42f50"/><path d="M34.5 27h31l5.6 10H28.9zM13.7 61h72.6l7 10H6.6z" fill="#ffd166"/><path d="M50 27h15.5l5.6 10H50zM50 61h36.3l7 10H50z" fill="#e8a23a"/><path d="M50 4Q29 54-3 92h9Q34 58 50 18zM50 4q21 50 53 88h-9Q66 58 50 18z" fill="#3a2a90" opacity=".75"/><path d="M50 24c-3 26-11 48-27 68h54C61 72 53 50 50 24z" fill="#120d3c"/><path d="M23 92l11-11h32l11 11z" fill="#6fe0ff" opacity=".6"/><path d="M32 57h36v25H32z" fill="#5a4cc0"/><path d="M36 61h28v17H36z" fill="#a4f2ff"/><path d="M50 61h14v17H50z" fill="#5fd0ff"/><path d="M46 63.5l10 6-10 6z" fill="#2c1d6e"/><path d="M43 82h14v5H43z" fill="#5a4cc0"/><path d="M50 24c-3 26-11 48-27 68h-9c18-18 32-42 36-68z" fill="#fff0d0"/><path d="M50 24c3 26 11 48 27 68h9C68 74 54 50 50 24z" fill="#d9b98a"/><path d="M43-12h5V6h-5zM53-12h5V6h-5z" fill="#4fdcc0"/>`,
  },
  bouncer: {
    bg: [
      "#2c0e58",
      "#e0459c",
      '<path d="M30 0L6 140h50zM130 0l24 140h-50z" fill="#fff" opacity=".13"/>' +
        floor("#6a1c60", "#8a2a78"),
    ],
    o: `<path d="M36 70v24M64 70v24" stroke="#160f2b" stroke-width="11" stroke-linecap="round"/><path d="M50-8l40 15-40 15L10 7z" fill="#a8ecff"/><path d="M10 7l40 15v56L10 63z" fill="#4a9cff"/><path d="M90 7L50 22v56l40-15z" fill="#4a30d8"/><path d="M10 45l40 15v18L10 63z" fill="#2a3060"/><path d="M90 45L50 60v18l40-15z" fill="#160f2b"/><path d="M42 57l8 3 8-3-8 21z" fill="#fff"/><path d="M50 63l-11-7v13zM50 63l11-7v13z" fill="#ff3d5a"/><path d="M8 10l42 15.5L92 10v7l-7 3c-1 11-5 16-15 19-9 2-13-1-15-8l-5 1-5-1c-2 7-6 10-15 8-10-3-14-8-15-19l-7-3z" fill="#0b0920"/><path d="M21 22l9 3-5 9zM60 32l9-4-3 10z" fill="#8a94d8"/><path d="M42 47h16" stroke="#160f2b" stroke-width="4" stroke-linecap="round"/><path d="M89 22c7 2 1 6 4 9s0 6 2 10" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/><path d="M0 52v42M100 52v42" stroke="#eda31c" stroke-width="7"/><path d="M-9 96h18M91 96h18" stroke="#ffd866" stroke-width="7" stroke-linecap="round"/><path d="M0 60c14 34 86 34 100 0" fill="none" stroke="#ff3d5a" stroke-width="8"/><path d="M8 69c12 16 32 17 42 17" fill="none" stroke="#ff9aaa" stroke-width="2.5"/><circle cx="0" cy="50" r="8" fill="#ffd866"/><circle cx="100" cy="50" r="8" fill="#ffd866"/>`,
  },
  "word-of-mouth": {
    bg: [
      "#45c4e0",
      "#d4f8e4",
      '<path d="M24 0h13v140H24z" fill="#fff"/><path d="M24 52h8v5h-8zM29 84h8v5h-8zM24 112h7v5h-7z" fill="#26315f"/><path d="M0 128q80-16 160 0v48H0z" fill="#3fae62"/>',
    ],
    o: `<path d="M38 92v8M62 92v8" stroke="#26315f" stroke-width="8" stroke-linecap="round"/><path d="M36 58L15 67" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/><path d="M64 58l21 9" fill="none" stroke="#cfd8f5" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/><path d="M34 50h32l20 42c-12 7-60 7-72 0z" fill="#f0384e"/><path d="M50 50h16l20 42c-6 4-20 5-36 5z" fill="#bf2148"/><path d="M13 71l15 9M87 71l-15 9" stroke="#ffb84a" stroke-width="7" stroke-linecap="round"/><path d="M45 50h10v47H45z" fill="#ffd166"/><path d="M18 83c16 6 48 6 64 0l4 8c-12 7-60 7-72 0z" fill="#ffd166"/><path d="M50 57v1M50 66v1M50 75v1" stroke="#f0384e" stroke-width="5" stroke-linecap="round"/><path d="M90 42l15-23" stroke="#26315f" stroke-width="4.5"/><circle cx="105" cy="19" r="5.5" fill="#f0384e"/><path d="M16 18C14-2 34-2 50-16 66-2 86-2 84 18z" fill="#ffd166"/><path d="M22 18C22 4 38 4 50-7 62 4 78 4 78 18z" fill="#f0384e"/><path d="M50-7C62 4 78 4 78 18H50z" fill="#bf2148"/><path d="M50 0l5 6-5 6-5-6z" fill="#7ce6ff"/><rect x="6" y="14" width="88" height="44" rx="9" fill="#ffb84a"/><path d="M50 14h35c5 0 9 4 9 9v26c0 5-4 9-9 9H50z" fill="#e88a2a"/><path d="M15 19h70v9H15z" fill="#fff6d0"/><path d="M22 19v5M31 19v5M40 19v5M49 19v5M58 19v5M77 19v5" stroke="#5a2c24" stroke-width="2.2"/><path d="M68 18v11" stroke="#f0384e" stroke-width="4"/><circle cx="23" cy="43" r="11" fill="#5a2c24"/><circle cx="77" cy="43" r="11" fill="#5a2c24"/><circle cx="23" cy="43" r="8" fill="#fff"/><circle cx="77" cy="43" r="8" fill="#fff"/><circle cx="25" cy="44" r="4.5" fill="#26315f"/><circle cx="75" cy="44" r="4.5" fill="#26315f"/><path d="M37 37h26c1 20-27 20-26 0z" fill="#5a2c24"/><path d="M39.5 42h21M42 47h16" stroke="#ffd166" stroke-width="2.2"/>`,
  },
  "show-off": {
    bg: [
      "#f0483e",
      "#ffb27a",
      '<path d="M80 70L10 20v34zM80 70l70-50v34zM80 70L52 0h20zM80 70l28-70H88z" fill="#fff" opacity=".22"/>',
    ],
    o: `<g transform="rotate(-5 50 50)"><path d="M23 50h54v56H23z" fill="#fff"/><path d="M50 50h27v56H50z" fill="#dfe4fa"/><path d="M28 50h44v43H28z" fill="#5b3fd6"/><path d="M50 50h22v43H50z" fill="#4730b4"/><path d="M39 63c-10-2-9 11 3 11M61 63c10-2 9 11-3 11" fill="none" stroke="#ffc83d" stroke-width="3.5"/><path d="M38 60h24c0 13-4 19-9 20v5h7v5H40v-5h7v-5c-5-1-9-7-9-20z" fill="#ffd866"/><path d="M50 60h12c0 13-4 19-9 20v5h7v5H50z" fill="#eda31c"/><path d="M22-6h34v14H22z" fill="#26315f"/><path d="M12 2h76c5 0 7 3 8 7l5 38c1 6-2 9-7 9H6c-5 0-8-3-7-9L4 9c1-4 3-7 8-7z" fill="#5fe0d0"/><path d="M50 2h38c5 0 7 3 8 7l5 38c1 6-2 9-7 9H50z" fill="#2fb0b0"/><path d="M12 47h76v7H12z" fill="#26315f"/><circle cx="50" cy="24" r="20" fill="#fff"/><circle cx="50" cy="24" r="15" fill="#26315f"/><circle cx="50" cy="24" r="9" fill="#4a6cff"/><circle cx="46" cy="20" r="4" fill="#fff"/><path d="M11 9h16v12H11z" fill="#fff6b0"/><circle cx="83" cy="15" r="6" fill="#ff4f68"/></g>`,
  },
} satisfies Record<string, Art>;
