import { cube, pad, spark, stars } from "./kit";
import type { Art } from "./kit";

/** Картридж 26×31 с центром в нуле. */
const cart = (t: string, a: string, b: string, label: string) =>
  `<g transform="${t}"><path d="M-13-15h26v26h-4v5H-9v-5h-4z" fill="${a}"/><path d="M0-15h13v26H9v5H0z" fill="${b}"/><path d="M-8-7H8V7H-8z" fill="${label}"/><path d="M-6 12.500H6" stroke="#ffe08a" stroke-width="3" stroke-dasharray="3 1.500"/><path d="M-8-11H8" stroke="#160f2b" stroke-width="2" opacity=".35"/></g>`;

/** Почтовая марка 22×26 с зубцами, центр в нуле. */
const stamp = (t: string, c: string) =>
  `<g transform="${t}"><path d="M-11-13h22v26h-22z" fill="#fff" stroke="#fff" stroke-width="3.500" stroke-dasharray="2 2"/><path d="M-9-11H9v22H-9z" fill="${c}"/></g>`;

/** Пиксельный рисунок: строки букв, цвет буквы — в `colors`, остальное прозрачно. */
const px = (
  x: number,
  y: number,
  s: number,
  rows: string[],
  colors: Record<string, string>,
) =>
  Object.entries(colors)
    .map(([key, color]) => {
      const runs = rows.flatMap((row, j) =>
        [...row.matchAll(new RegExp(`${key}+`, "g"))].map((m) => {
          const w = m[0].length * s;
          return `M${+(x + (m.index ?? 0) * s).toFixed(1)} ${+(y + j * s).toFixed(1)}h${w}v${s + 0.2}h-${w}z`;
        }),
      );
      return `<path d="${runs.join("")}" fill="${color}"/>`;
    })
    .join("");

export const games = {
  taster: {
    bg: [
      "#7d1747",
      "#f0708c",
      '<circle cx="80" cy="82" r="58" fill="#fff" opacity=".1"/>',
    ],
    o: `<path d="M37 110h26l6 22H31z" fill="#26315f"/><path d="M33 102h34v10H33z" fill="#dfe6ff"/><path d="M40 98L20 83M46 95L38 82M54 95L62 82M60 98L82 83" stroke="#fff" stroke-width="8.500" stroke-linecap="round"/><path d="M36 96c4-6 24-6 28 0v8H36z" fill="#fff"/><path d="M54 95L62 82M60 98L82 83" stroke="#d5dcf5" stroke-width="8.500" stroke-linecap="round"/><path d="M50 91c6 0 12 2 14 5v8H50z" fill="#d5dcf5"/><ellipse cx="50" cy="73" rx="58" ry="9" fill="#8f9bd0"/><ellipse cx="50" cy="70" rx="58" ry="9" fill="#e9eeff"/><path d="M50 61c32 0 58 4 58 9s-26 9-58 9z" fill="#c3cdf0"/>${(
      [
        [15, 48, "#3cc2ff", "#2a86dc", "#ffe08a", "#7ed957"],
        [85, 48, "#3ddc97", "#1fa870", "#fff4e0", "#ffd166"],
        [50, 52, "#a06cf5", "#7a3fd0", "#ffd166", "#ff3d5a"],
      ] as const
    )
      .map(
        ([x, y, a, b, l, o]) =>
          `<path d="M${x} ${+y - 44}V${y}" stroke="#ffe9c7" stroke-width="3.500" stroke-linecap="round"/><circle cx="${x}" cy="${+y - 24}" r="8.500" fill="${o}"/><circle cx="${+x - 3}" cy="${+y - 27}" r="2.400" fill="#fff" opacity=".8"/>${cart(`translate(${x} ${y}) scale(1.150)`, String(a), String(b), String(l))}<path d="M${x} ${+y + 18}v5" stroke="#ffe9c7" stroke-width="3.500" stroke-linecap="round"/>`,
      )
      .join("")}`,
  },
  collector: {
    bg: [
      "#14694f",
      "#8fdc86",
      '<path d="M0 134h160v42H0z" fill="#7a4a2c"/><path d="M0 134h160v5H0z" fill="#a0683f"/>',
    ],
    o: `<path d="M-8 34h112v65H-8z" fill="#c93350"/><path d="M48 34h56v65H48z" fill="#96233f"/><path d="M-3 30c18-6 38-5 51 3v61c-14-7-33-8-51-3z" fill="#fff4e0"/><path d="M99 30c-18-6-38-5-51 3v61c14-7 33-8 51-3z" fill="#ecd6bb"/>${stamp("translate(10 46) rotate(-3)", "#3cc2ff")}<path d="M5 53l8-10 4-1-1 4-9 9zM4 50l5 5" fill="#fff" stroke="#fff" stroke-width="2"/>${stamp("translate(35 48) rotate(3)", "#ff8a3d")}<circle cx="35" cy="48" r="6" fill="#ffe08a"/><path d="M26 51c4 3 15-1 18-6" stroke="#7a2f3a" stroke-width="3" fill="none"/>${stamp("translate(10 76) rotate(-3)", "#ff6f9c")}<path d="M10 83c-13-8-6-15 0-9 6-6 13 1 0 9z" fill="#fff"/><path d="M27 64h17v22H27z" fill="none" stroke="#c9ad88" stroke-width="2.500" stroke-dasharray="4 3"/><g transform="rotate(10 70 42)">${stamp("translate(70 44) scale(2.050)", "#7a3fd0")}${px(55, 30, 5, ["g....g", ".gggg.", "gwggwg", "gggggg", "gkkkkg", ".g..g."], { g: "#7ef0a0", w: "#fff", k: "#26315f" })}</g><path d="M84 22L112-8M90 27l28-24" stroke="#26315f" stroke-width="6" stroke-linecap="round"/><path d="M83 21l10-10M88 27l10-9" stroke="#dfe6ff" stroke-width="5" stroke-linecap="round"/>`,
  },
  omnivore: {
    bg: [
      "#ff9f1c",
      "#ffe48a",
      '<path d="M0 134h160v42H0z" fill="#c8641a"/><path d="M0 134h160v5H0z" fill="#e88430"/>',
    ],
    o: `<g transform="translate(4 14) scale(.88)"><path d="M10 90h14v8H10zM76 90h14v8H76z" fill="#26315f"/><path d="M8 40h76l6 26H8z" fill="#5a1030"/><path d="M22 66c4-14 34-16 46 0z" fill="#ff6f8c"/><circle cx="82" cy="46" r="25" fill="#e4eaff"/><path d="M82 46l25-3a25 25 0 0 1-12 24z" fill="#7de0ff"/><path d="M82 46l-6-24a25 25 0 0 1 18 2z" fill="#ff9ec4"/><circle cx="82" cy="46" r="8" fill="#8f9bd0"/><circle cx="82" cy="46" r="3.500" fill="#ffc45a"/><path d="M4 60h88v28a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6z" fill="#8a4bd8"/><path d="M48 60h44v28a6 6 0 0 1-6 6H48z" fill="#6a30b4"/><path d="M4 62l7-14 8 14 8-14 8 14 8-14 8 14 8-14 8 14 8-14 8 14z" fill="#fff"/><path d="M4 60h88v7H4z" fill="#ffc83d"/><g transform="rotate(-15 4 40)"><path d="M34 6V0c0-5 3-7 7-7h16c4 0 7 2 7 7v6" fill="none" stroke="#26315f" stroke-width="7"/><path d="M4 38V10a6 6 0 0 1 6-6h78a6 6 0 0 1 6 6v28z" fill="#a06cf5"/><path d="M50 4h38a6 6 0 0 1 6 6v28H50z" fill="#7f45d4"/><path d="M4 36l7 14 8-14 8 14 8-14 8 14 8-14 8 14 8-14 8 14 8-14z" fill="#fff"/><path d="M4 32h90v7H4z" fill="#ffc83d"/><circle cx="42" cy="17" r="10" fill="#fff"/><circle cx="68" cy="17" r="10" fill="#fff"/><circle cx="46" cy="19" r="5" fill="#160f2b"/><circle cx="72" cy="19" r="5" fill="#160f2b"/></g></g>`,
  },
  museum: {
    bg: [
      "#2f8fe8",
      "#c4ecff",
      '<path d="M118 40c4-10 16-10 20 0 10 0 10 12 2 12h-26c-8-2-6-12 4-12z" fill="#fff" opacity=".85"/><path d="M0 126h160v50H0z" fill="#57b368"/><path d="M58 134h44l14 42H44z" fill="#ffe3b0"/>',
    ],
    o: `<path d="M4 34h92v48H4z" fill="#2b2f6b"/>${px(12.5, 43, 3.5, ["..v..", ".vvv.", "vvvvv", ".sks.", ".www.", "vwwwv", ".vvv.", ".v.v."], { v: "#b06cff", s: "#ffd9b0", k: "#160f2b", w: "#fff" })}${px(41.3, 39.5, 3.5, ["y...y", "yyyyy", "ykyky", "yyyyy", ".ooo.", "ooooo", ".ooo.", ".o.o.", ".o.o."], { y: "#ffd166", k: "#160f2b", o: "#ff5a6e" })}${px(70, 43, 3.5, [".ggg.", "ggggg", "gwkwg", "ggggg", "gkkkg", "ggggg", ".g.g.", ".g.g."], { g: "#5fe08a", k: "#17603c", w: "#fff" })}<path d="M11 71h20v11H11zM40 71h20v11H40zM69 71h20v11H69z" fill="#bcc6f2"/><path d="M2 36h8v46h-8zM31.3 36h8v46h-8zM60.7 36h8v46h-8zM90 36h8v46h-8z" fill="#fff"/><path d="M6.5 36h3.5v46h-3.5zM35.8 36h3.5v46h-3.5zM65.2 36h3.5v46h-3.5zM94.5 36h3.5v46h-3.5z" fill="#c3cdf0"/><path d="M0 34h12v5h-12zM0 78h12v5h-12zM29.3 34h12v5h-12zM29.3 78h12v5h-12zM58.7 34h12v5h-12zM58.7 78h12v5h-12zM88 34h12v5h-12zM88 78h12v5h-12z" fill="#e9eeff"/><path d="M50-2L106 28H-6z" fill="#fff"/><path d="M50-2l56 30H50z" fill="#cfd8f7"/><path d="M50 6l32 18H18z" fill="#8fa0e0"/><path d="M-4 26h108v9H-4z" fill="#f3f4ff"/><path d="M50 26h54v9H50z" fill="#bcc6f2"/>${cube("translate(50 17) scale(.38)", "#ffe08a", "#ffb52e", "#d98a12")}<path d="M-4 82h108v7H-4z" fill="#f3f4ff"/><path d="M-10 89h120v9H-10z" fill="#cfd8f7"/><path d="M50 82h54v7h6v9H50z" fill="#a5b1e2" opacity=".6"/>`,
  },
  "shelf-of-shame": {
    bg: [
      "#2e2550",
      "#8272b0",
      '<g fill="none" stroke="#fff" stroke-width="2.500" opacity=".3"><path d="M16 51l40 34M80 14L36 96M16 51l12 60M54 30c-2 12-12 22-34 34M66 22c0 22-12 42-42 62"/></g><path d="M0 132h160v14H0z" fill="#b5763f"/><path d="M0 132h160v5H0z" fill="#d89a5a"/><path d="M0 146h160v30H0z" fill="#1f1838"/>',
    ],
    o: `<path d="M97-10v28" stroke="#fff" stroke-width="2" opacity=".6"/><path d="M97 25l-10-7-3 5M97 27H85l-2 6M97 25l10-7 3 5M97 27h12l2 6" stroke="#160f2b" stroke-width="2.500" fill="none"/><circle cx="97" cy="25" r="7" fill="#160f2b"/><circle cx="94.500" cy="25" r="2" fill="#fff"/><circle cx="99.500" cy="25" r="2" fill="#fff"/><path d="M22 18L6 22l5 8-7 8 7 8-7 8 7 8-7 8 7 8-7 8 7 5-3 5h16zM80 18l12 4-4 8 7 8-7 8 7 8-7 8 7 8-7 8 7 8-7 5 3 5H80z" fill="#bfe0ff" opacity=".75"/><path d="M18 14h10v82H18z" fill="#8f2440"/><path d="M28 14h54v82H28z" fill="#ff5a6e"/><path d="M55 14h27v82H55z" fill="#d8405a"/><path d="M28 24h54v11H28z" fill="#ffd166"/><path d="M55 24h27v11H55z" fill="#ec9a1e"/><circle cx="43" cy="58" r="10" fill="#fff"/><circle cx="67" cy="58" r="10" fill="#fff"/><circle cx="44" cy="62" r="5.500" fill="#160f2b"/><circle cx="66" cy="62" r="5.500" fill="#160f2b"/><circle cx="42" cy="59" r="2" fill="#fff"/><circle cx="64" cy="59" r="2" fill="#fff"/><path d="M33 48l13-5M77 48l-13-5" stroke="#7a1530" stroke-width="4" stroke-linecap="round"/><path d="M47 83c4-7 12-7 16 0" stroke="#7a1530" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M18 78L76 20h6v6L18 90zM54 96l28-28v11L65 96z" fill="#fff" opacity=".35"/><path d="M11 15c2-5 7-6 12-6C30 0 44-1 52 4c9-5 21-3 26 4 6 0 11 3 11 8-4 5-9 4-11 1-2 8-10 8-11 1-5 2-9 1-12 0-2 6-9 6-11 0-4 2-9 2-12 0-2 9-11 8-12 1-4 2-8 1-9-4z" fill="#cbc7d9"/><path d="M52 4c9-5 21-3 26 4 6 0 11 3 11 8-4 5-9 4-11 1-2 8-10 8-11 1-5 2-9 1-12 0-1 3-2 4-3 4z" fill="#a7a2bd"/>`,
  },
  bulldozer: {
    bg: [
      "#0f7f96",
      "#b4f0d8",
      '<path d="M0 130h160v46H0z" fill="#9a6236"/><path d="M0 130h160v5H0z" fill="#c4854c"/>',
    ],
    o: `<g transform="translate(5 10) scale(.9)">${[
      [75, 86, 0, "#ff5a6e", "#c93350"],
      [92, 86, 4, "#3cc2ff", "#2a7fd0"],
      [108, 87, -6, "#ffc83d", "#ec9a1e"],
      [82, 68, -7, "#a06cf5", "#6a30b4"],
      [100, 68, 8, "#3ddc97", "#1fa870"],
      [92, 48, -12, "#ff9ec4", "#e0588e"],
      [88, 29, 10, "#ff8a3d", "#e0641e"],
    ]
      .map(
        ([x, y, r, a, b]) =>
          `<g transform="translate(${x} ${y}) rotate(${r}) scale(1.080)"><path d="M-9-9H9V9H-9z" fill="${a}"/><path d="M0-9h9V9H0z" fill="${b}"/><path d="M-5-5H5V3H-5z" fill="#fff4e0"/></g>`,
      )
      .join(
        "",
      )}<g transform="translate(-6 13) scale(.86)"><path d="M46 24V6" stroke="#26315f" stroke-width="6"/><circle cx="42" cy="-4" r="7" fill="#fff" opacity=".7"/><circle cx="31" cy="-12" r="5" fill="#fff" opacity=".5"/><path d="M2 18h32l4 34H2z" fill="#26315f"/><path d="M8 24h20l3 22H8z" fill="#9fe8ff"/><path d="M8 24h8l-8 14z" fill="#fff" opacity=".7"/><path d="M-3 11h42v9H-3z" fill="#ff8a3d"/><path d="M-4 46h38l4-22h20l4 20v24H-4z" fill="#ffc83d"/><path d="M34 46l4-22h20l4 20v24H28z" fill="#ec9a1e"/><path d="M43 33h10M43 41h10" stroke="#a8660e" stroke-width="4" stroke-linecap="round"/><path d="M8 62h46a16 16 0 0 1 0 32H8a16 16 0 0 1 0-32z" fill="#26315f"/><path d="M8 70h46a8 8 0 0 1 0 16H8a8 8 0 0 1 0-16z" fill="#5a6cb8"/><circle cx="9" cy="78" r="6" fill="#dfe6ff"/><circle cx="31" cy="78" r="6" fill="#dfe6ff"/><circle cx="53" cy="78" r="6" fill="#dfe6ff"/><path d="M34 78l44-8" stroke="#ff8a3d" stroke-width="8" stroke-linecap="round"/></g><path d="M64 40c-9 17-8 39 10 55H58c-12-15-12-41-5-55z" fill="#e9eeff"/><path d="M53 40h5c-7 17-6 41 6 55h-6c-12-15-12-41-5-55z" fill="#8f9bd0"/></g>`,
  },
  "old-guard": {
    bg: [
      "#7a2f3a",
      "#d9814c",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#ffe3a8" opacity=".2"/>',
    ],
    o: `<path d="M14 12h64l10 10v64a5 5 0 0 1-5 5H17a5 5 0 0 1-5-5V14z" fill="#4a5bb0"/><path d="M50 12h28l10 10v64a5 5 0 0 1-5 5H50z" fill="#36448c"/><path d="M30 12h38v22H30z" fill="#dfe6ff"/><path d="M54 15h8v16h-8z" fill="#36448c"/><circle cx="37" cy="48" r="6" fill="#fff"/><circle cx="63" cy="48" r="6" fill="#fff"/><circle cx="38" cy="49" r="3" fill="#160f2b"/><circle cx="62" cy="49" r="3" fill="#160f2b"/><path d="M29 40l12 2M71 40l-12 2" stroke="#e9ebf5" stroke-width="4" stroke-linecap="round"/><path d="M50 58c-6-6-16-2-20 4-3 4-8 4-10 1 1 10 20 13 30 3 10 10 29 7 30-3-2 3-7 3-10-1-4-6-14-10-20-4z" fill="#e9ebf5"/><path d="M22 76h8v6h-8zM36 76h8v6h-8zM50 76h8v6h-8z" fill="#ff5a6e"/><circle cx="26" cy="88" r="6" fill="#ffd166"/><circle cx="40" cy="88" r="6" fill="#dfe6ff"/><circle cx="54" cy="88" r="6" fill="#ffab5a"/>`,
  },
  fresh: {
    bg: [
      "#1c2470",
      "#6a7cf0",
      '<circle cx="80" cy="106" r="60" fill="#ff8a3d" opacity=".35"/>',
    ],
    o: `<g transform="translate(5 6) scale(.9)"><g stroke="#fff" stroke-width="5.500" fill="none" stroke-linecap="round" opacity=".85"><path d="M26 28c-8-8 6-12 0-22M50 24c-8-9 7-14 0-26M74 28c-8-8 6-12 0-22"/></g><path d="M16 36h68l12 44v10H4V80z" fill="#2b3360"/><path d="M16 36h68l12 44H4z" fill="#c3ccee"/><path d="M21 41h58l9 34H12z" fill="#4a5590"/><path d="M50 41h29l9 34H50z" fill="#3b4478"/>${[
      [35, 50, 0.84],
      [66, 50, 0.84],
      [31, 66, 1],
      [69, 66, 1],
    ]
      .map(
        ([x, y, k]) =>
          `<g transform="translate(${x} ${y}) scale(${k})"><ellipse cy="3" rx="17" ry="10" fill="#ff6a2b"/><ellipse rx="17" ry="10" fill="#dfe6ff"/><path d="M0 0L-16-4C-13-8-9-9-6-9.500zM0 0l16 4C13 8 9 9 6 9.500z" fill="#5fd8ff"/><path d="M0 0l-6-9.500H1zM0 0l6 9.500H-1z" fill="#ff8ec4"/><ellipse rx="6" ry="3.600" fill="#fff"/><ellipse rx="3" ry="1.800" fill="#3b4478"/></g>`,
      )
      .join(
        "",
      )}${[-1, 1].map((k) => `<g transform="translate(50 0) scale(${k} 1)"><path d="M31 70c-3-7 4-12 10-7l3 3c0-10 5-17 12-17 8 0 11 7 10 16l-3 22-19 2c-7-5-10-12-13-19z" fill="${k < 0 ? "#ff5a6e" : "#e0445a"}"/><path d="M44 66l3 10" stroke="#96233f" stroke-width="3.500" stroke-linecap="round"/><path d="M40 87l25-3 1 11-24 4z" fill="#fff4e0"/></g>`).join("")}</g>`,
  },
  palette: {
    bg: [
      "#f2568c",
      "#ffd2c0",
      '<circle cx="126" cy="50" r="16" fill="#fff" opacity=".3"/><circle cx="34" cy="116" r="12" fill="#fff" opacity=".3"/>',
    ],
    o: `<path fill-rule="evenodd" d="M50 12C84 6 110 30 107 56c-2 18-18 24-31 19-10-4-16 3-13 11 4 13-22 16-41 6C2 82-10 60-3 40 4 22 26 14 50 12zM43 73a8 8 0 1 0 .1 0z" fill="#a8703c" transform="translate(1 5)"/><path fill-rule="evenodd" d="M50 12C84 6 110 30 107 56c-2 18-18 24-31 19-10-4-16 3-13 11 4 13-22 16-41 6C2 82-10 60-3 40 4 22 26 14 50 12zM43 73a8 8 0 1 0 .1 0z" fill="#ffdca0"/><g transform="translate(-1 -1) rotate(32 22 52)"><path d="M22 12c5 6 8 10 8 15v28h9c5 0 5 9 0 9h-12v10c5 3 4 12-5 12s-10-9-5-12V64H5c-5 0-5-9 0-9h9V27c0-5 3-9 8-15z" fill="#2f7bff"/><path d="M20 28v22" stroke="#b5dcff" stroke-width="4" stroke-linecap="round"/></g><circle cx="29" cy="82" r="4" fill="#2f7bff"/><circle cx="56" cy="35" r="14" fill="none" stroke="#8a3fe0" stroke-width="7"/><path d="M43 34h26M56 35v14" stroke="#8a3fe0" stroke-width="7"/><path d="M45 29c2-5 6-7 10-7" stroke="#d9b8ff" stroke-width="3" stroke-linecap="round" fill="none"/><circle cx="74" cy="22" r="4" fill="#8a3fe0"/><circle cx="87" cy="53" r="16" fill="#ff5a2b"/><path d="M71 53h32M87 37v32M77 41c6 7 6 17 0 24M97 41c-6 7-6 17 0 24" stroke="#8f2412" stroke-width="3" fill="none"/><circle cx="100" cy="33" r="3.500" fill="#ff5a2b"/><path d="M58 60c8-6 14 0 10 6-3 5-12 6-13 1-1-3 0-5 3-7z" fill="#2fc48a"/>`,
  },
  pedal: {
    bg: [
      "#120a34",
      "#6a35c8",
      '<g stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".28"><path d="M18 66h18M14 90h16M20 114h16M30 134h100"/></g>',
    ],
    o: `<g transform="translate(-4 0)"><path d="M42 40h48v30H42z" fill="#1a0a24"/><path d="M2 58C2 26 24 8 52 8c22 0 38 12 44 30l-6 6H56c-8 0-12 5-12 11 0 7 5 11 12 11h42l5 12c3 12-3 18-15 18H20C8 92 2 78 2 58z" fill="#ff4d5e"/><path d="M56 66h42l5 12c3 12-3 18-15 18H50V65c2 1 4 1 6 1z" fill="#c42c48"/><path d="M52 8c9 0 16 2 23 5C44 14 24 36 23 72H4C-2 34 20 8 52 8z" fill="#fff"/><path d="M52 8c9 0 16 2 23 5-12 0-22 4-30 10-6-2-12 0-20 8-12 10-16 24-15 41H4C-2 34 20 8 52 8z" fill="#dfe6ff"/><path d="M7 74h45v16H15c-4-5-6-10-8-16z" fill="#fff"/><path d="M12 74h8v8h-8zM20 82h8v8h-8zM28 74h8v8h-8zM36 82h8v8h-8zM44 74h8v8h-8z" fill="#26315f"/><path d="M66 80h26M68 88h22" stroke="#7a1530" stroke-width="4" stroke-linecap="round"/><path d="M46 65c-4-10 2-20 12-21 13-1 24 0 32-6 9-7 7-20 0-32 11 5 16 14 15 24 4-4 5-10 4-16 11 18 9 50-11 51z" fill="#ff7a1f"/><path d="M54 65c-2-8 3-13 10-13 14-1 25 0 33-14 5 9 2 25-9 27z" fill="#ffd166"/><path d="M65 65c0-4 4-6 9-6 7 0 12-1 16-5 0 6-3 11-8 11z" fill="#fff7dc"/><path d="M36 46C38 28 58 14 86 22l5 9-7 9c-12 5-26 2-36 8z" fill="#26315f"/><path d="M50 32c8-6 18-7 28-5" stroke="#7fa0ff" stroke-width="5" stroke-linecap="round" fill="none"/><circle cx="40" cy="48" r="7" fill="#ffc83d"/></g>`,
  },
  d20: {
    bg: [
      "#0b4a5e",
      "#22b0a0",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".12"/>',
    ],
    o: `<path d="M50 4l42 24v46L50 98 8 74V28z" fill="#7a3fd0"/><path d="M50 4L22 64 8 28z" fill="#b48cff"/><path d="M50 4l28 60 14-36z" fill="#8a4be6"/><path d="M50 4L22 64h56z" fill="#a06cf5"/><path d="M8 28l14 36L8 74z" fill="#8f5be8"/><path d="M92 28L78 64l14 10z" fill="#5a28a8"/><path d="M22 64L8 74l42 24z" fill="#6a34bc"/><path d="M78 64l14 10-42 24z" fill="#47208a"/><path d="M22 64h56L50 98z" fill="#7a3fd0"/><text x="50" y="56" text-anchor="middle" font-size="27" font-weight="800" fill="#ffe08a" font-family="Inter,sans-serif">20</text>${spark(16, 12, 1.2, "#ffe08a")}${spark(90, 8, 0.9, "#ffe08a")}`,
  },
  indie: {
    bg: [
      "#ffb84d",
      "#fff2c0",
      '<path d="M24 64h12v12H24zM124 84h12v12h-12zM74 24h12v12H74zM28 104h8v8h-8z" fill="#fff" opacity=".55"/><path d="M0 134h160v42H0z" fill="#e0853a"/><path d="M0 134h160v5H0z" fill="#f2a45a"/>',
    ],
    o: `${px(11, -3, 6.5, ["ll........ll", "lll......lll", "dlll....llld", ".dlll..llld.", "..ddl.gldd..", ".....gg.....", ".....g......", ".....g......"], { l: "#5fd068", d: "#2f9e52", g: "#2a8048" })}<path d="M28 40h44v8H28z" fill="#5a3420"/><path d="M17 50h66v38h-8v10H25V88h-8z" fill="#8f7ae6"/><path d="M50 50h33v38h-8v10H50z" fill="#6a52c4"/><path d="M12 44h76v11H12z" fill="#b0a0f5"/><path d="M50 44h38v11H50z" fill="#8f7ae6"/><path d="M26 60h48v23H26z" fill="#fff4e0"/>${px(39.5, 62.5, 3, [".rr.rr.", "rrrrrrr", "rrrrrrr", ".rrrrr.", "..rrr..", "...r..."], { r: "#ff5a6e" })}<path d="M30 93.500h41" stroke="#ffd166" stroke-width="6" stroke-dasharray="5 4"/>`,
  },
  simulator: {
    bg: [
      "#3f9df0",
      "#d2f1ff",
      '<path d="M28 60c4-10 16-10 20 0 8 0 8 10 2 10H26c-8 0-6-10 2-10z" fill="#fff" opacity=".7"/><path d="M0 128h160v48H0z" fill="#5fb84e"/><path d="M0 128h160v5H0z" fill="#8bd86a"/><path d="M40 176l24-40M80 176v-40M120 176l-24-40" stroke="#4a9c3e" stroke-width="5"/>',
    ],
    o: `<g transform="translate(5 5) scale(.95)"><path d="M52 40V14" stroke="#26315f" stroke-width="6"/><path d="M-2 4h44v8H-2z" fill="#a82440"/><path d="M2 12h34l4 36H2z" fill="#9fe8ff"/><path d="M2 12h5v36H2zM31 12h5l4 36h-6z" fill="#c93350"/><path d="M0 46h38v-9h42c12 0 18 8 18 20v23H10z" fill="#ff5a6e"/><path d="M10 68h88v12H10z" fill="#c93350"/><circle cx="14" cy="69" r="28" fill="#26315f"/><circle cx="14" cy="69" r="16" fill="#ffc83d"/><circle cx="14" cy="69" r="6" fill="#a8660e"/><circle cx="76" cy="83" r="14" fill="#26315f"/><circle cx="76" cy="83" r="7" fill="#ffc83d"/><circle cx="60" cy="50" r="8" fill="#fff"/><circle cx="83" cy="50" r="8" fill="#fff"/><circle cx="61" cy="53" r="4" fill="#160f2b"/><circle cx="84" cy="53" r="4" fill="#160f2b"/><path d="M51 50a9 9 0 0 1 18 0zM74 50a9 9 0 0 1 18 0z" fill="#a82440"/><path d="M64 67c4-6 16-6 22 0" stroke="#5a1030" stroke-width="4.500" stroke-linecap="round" fill="none"/><path d="M82 68l26-22" stroke="#fff" stroke-width="10" stroke-linecap="round"/><path d="M84 66.500l17-14.500" stroke="#ff2d4a" stroke-width="4" stroke-linecap="round"/><path d="M58 36c-6-22 38-26 34-2-8 5-26 6-34 2z" fill="#7a5cf0"/><path d="M75 16c10 0 18 6 17 18-5 3-11 4-17 4z" fill="#5a3cc8"/><path d="M68 10h14l-3 9h-8z" fill="#ffd166"/><path d="M64 28c1-4 4-6 7-7" stroke="#d0c4ff" stroke-width="3.500" stroke-linecap="round" fill="none"/></g>`,
  },
  "armchair-sport": {
    bg: [
      "#ff8a4d",
      "#ffe2a8",
      '<path d="M0 136h160v40H0z" fill="#8a3a4a"/><path d="M34 136h10v12H34zM116 136h10v12h-10z" fill="#3a1a30"/><path d="M36 78c0-10 6-16 16-16h56c10 0 16 6 16 16v50H36z" fill="#8a4bd8"/><path d="M80 62v60" stroke="#6a30b4" stroke-width="4"/><path d="M36 112h88v26H36z" fill="#a06cf5"/><path d="M36 134h88v6H36z" fill="#6a30b4"/><path d="M10 104c0-14 28-14 28 0v36H10zM122 104c0-14 28-14 28 0v36h-28z" fill="#7a3fd0"/>',
    ],
    o: `<g transform="translate(0 -2) rotate(-12 50 50)"><path d="M26 41h48v16H26z" fill="#8f9bd0"/><path d="M26 41h48v6H26z" fill="#fff"/><path d="M33 38h7v22h-7zM60 38h7v22h-7z" fill="#26315f"/>${pad("translate(37 14.500) rotate(90) scale(.84)", "#ffffff", "#ccd6fa")}${pad("translate(63 83.500) rotate(-90) scale(.84)", "#ffffff", "#ccd6fa")}</g>`,
  },
  "top-score": {
    bg: [
      "#25125c",
      "#9a4ee8",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#ffd166" opacity=".2"/>',
    ],
    o: `${[-1, 1]
      .map(
        (k) =>
          `<g transform="translate(50 2) scale(${k * 0.92} 1)"><path d="M4 100C38 96 56 70 48 14" fill="none" stroke="#1fa870" stroke-width="4"/>${[
            [48, 16, -6],
            [53, 36, 16],
            [52, 56, -60],
            [53, 56, 30],
            [47, 76, 50],
            [33, 91, 68],
          ]
            .map(
              ([x, y, r]) =>
                `<path transform="translate(${x} ${y}) rotate(${r})" d="M0 4C-9-4-7-14 0-20 7-14 9-4 0 4z" fill="#3ddc97"/>`,
            )
            .join("")}</g>`,
      )
      .join(
        "",
      )}<path d="M16 36l14-12h50L70 36z" fill="#fff3c4"/><path d="M16 36h54l10 38H4z" fill="#ffc83d"/><path d="M70 36l10-12 16 36-16 14z" fill="#b8740f"/><path d="M42 36h28l10 38H42z" fill="#f5b024"/><text x="42" y="66" text-anchor="middle" font-size="29" font-weight="800" fill="#8a5208" font-family="Inter,sans-serif">90</text>${spark(26, 28, 1.5)}`,
  },
  "bad-taste": {
    bg: [
      "#1f7a50",
      "#b2e67a",
      '<circle cx="80" cy="84" r="54" fill="#fff" opacity=".14"/>',
    ],
    o: `<path d="M50 18C68 10 94 18 100 44c4 24-12 46-36 48H36C12 90-4 68 0 44 6 18 32 10 50 18z" fill="#ff5146"/><path d="M50 18C68 10 94 18 100 44c4 24-12 46-36 48H50z" fill="#d5303a"/><path d="M12 48c0-10 5-17 12-20" stroke="#ffb0a0" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M50 16V5" stroke="#1d6b3a" stroke-width="6" stroke-linecap="round"/><path d="M50 14c8-6 20-6 28 2-8 0-12 2-15 6-5-3-9-3-13 6-4-9-8-9-13-6-3-4-7-6-15-6 8-8 20-8 28-2z" fill="#3fbf5a"/><path d="M22 40l16 3" stroke="#6a1020" stroke-width="4.500" stroke-linecap="round"/><path d="M58 34c6-5 12-6 18-3" stroke="#6a1020" stroke-width="4.500" stroke-linecap="round" fill="none"/><ellipse cx="32" cy="52" rx="7" ry="6" fill="#fff"/><path d="M24 52c0-8 16-8 16 0z" fill="#b0202e"/><circle cx="33" cy="54" r="3" fill="#160f2b"/><circle cx="68" cy="51" r="13" fill="#e8fbff"/><circle cx="68" cy="51" r="13" fill="none" stroke="#ffc83d" stroke-width="4"/><circle cx="68" cy="53" r="5" fill="#160f2b"/><path d="M80 56c10 10 10 22 4 34" stroke="#ffc83d" stroke-width="3" fill="none" stroke-dasharray="1 5" stroke-linecap="round"/><path d="M40 72c6-5 14-5 20 1" stroke="#6a1020" stroke-width="4.500" stroke-linecap="round" fill="none"/><path d="M50 90L24 78v26zM50 90l26-12v26z" fill="#4a6cf0"/><path d="M50 90l26-12v26z" fill="#2f48b8"/><circle cx="50" cy="91" r="7" fill="#7fa0ff"/>`,
  },
  fan: {
    bg: [
      "#123a9c",
      "#74b8ff",
      '<path d="M24 30l24 40M136 30l-24 40" stroke="#fff" stroke-width="16" opacity=".12"/><g fill="#0d2c78"><circle cx="24" cy="130" r="11"/><circle cx="48" cy="134" r="11"/><circle cx="72" cy="130" r="11"/><circle cx="96" cy="134" r="11"/><circle cx="120" cy="130" r="11"/><circle cx="142" cy="134" r="11"/><path d="M0 134h160v42H0z"/></g>',
    ],
    o: `${pad("translate(-4 0) scale(1.320)")}${(
      [
        [16, "M34 46h20v46H34z", 34],
        [-16, "M46 46h20v46H46z", 46],
      ] as const
    )
      .map(
        ([r, d, x], i) =>
          `<g transform="rotate(${r} 50 46)"><path d="${d}" fill="${i ? "#ff3d5a" : "#c92848"}"/><path d="M${x} 62h20v8H${x}zM${x} 78h20v8H${x}z" fill="${i ? "#ffd166" : "#e0a030"}"/><path d="M${+x + 2} 92v7M${+x + 7.5} 92v7M${+x + 13} 92v7M${+x + 18} 92v7" stroke="${i ? "#ff3d5a" : "#c92848"}" stroke-width="3.500"/></g>`,
      )
      .join(
        "",
      )}<path d="M37 9c0-4 26-4 26 0l1 38H36z" fill="#ff3d5a"/><path d="M36.800 17h26.400v8H36.500zM36.300 33h27.500v8H36z" fill="#ffd166"/><path d="M52 6c6 0 11 1 11 3l1 38H52z" fill="#7a1030" opacity=".22"/><rect x="33" y="43" width="34" height="15" rx="7" fill="#ff3d5a"/><path d="M50 43h10c10 0 10 15 0 15H50z" fill="#d42c4a"/><path d="M40 48h8" stroke="#ff9aa8" stroke-width="3.500" stroke-linecap="round"/>`,
  },
  carousel: {
    bg: ["#5a3fc8", "#ffb3d0", stars],
    o: `<path d="M50 6V-12" stroke="#fff" stroke-width="3.500"/><path d="M51-13l18 5-18 6z" fill="#3cc2ff"/><path d="M46 30h8v56h-8z" fill="#ffc83d"/>${[
      [16, 60, "#3cc2ff", "#2a86dc", "#ffe08a"],
      [84, 54, "#3ddc97", "#1fa870", "#fff4e0"],
      [50, 64, "#ff5a6e", "#c93350", "#fff4e0"],
    ]
      .map(
        ([x, y, a, b, l]) =>
          `<path d="M${x} 34v52" stroke="#fff0b8" stroke-width="4"/>${cart(`translate(${x} ${y}) scale(1.150)`, String(a), String(b), String(l))}`,
      )
      .join(
        "",
      )}<path d="M50 4C36 18 14 24-4 30h108C86 24 64 18 50 4z" fill="#fff"/><path d="M50 4C36 18 14 24-4 30h20C28 22 44 14 50 4zM50 4C46 16 38 24 34 30h32C62 24 54 16 50 4zM50 4c6 10 22 18 34 26h20C86 24 64 18 50 4z" fill="#ff5a8c"/><path d="M-6 28h112v6c-4 8-14 8-16 0-4 8-12 8-16 0-4 8-12 8-16 0-4 8-12 8-16 0-4 8-12 8-16 0-4 8-12 8-16 0-2 8-12 8-16 0z" fill="#ffc83d"/><path d="M50 28h56v6c-4 8-14 8-16 0-4 8-12 8-16 0-4 8-12 8-16 0-2 4-5 6-8 6z" fill="#ec9a1e"/><path d="M-4 84h108v8H-4z" fill="#fff"/><path d="M2 92h96v8H2z" fill="#ff5a8c"/><path d="M50 84h54v8H50z" fill="#d5dcf5"/><path d="M50 92h48v8H50z" fill="#d43a70"/>`,
  },
  "old-friend": {
    bg: [
      "#1f9a96",
      "#c4f2d8",
      '<path d="M0 134h160v42H0z" fill="#f0a35a"/><path d="M0 134h160v5H0z" fill="#ffc383"/>',
    ],
    o: `<circle cx="24" cy="12" r="13" fill="#a8642e"/><circle cx="76" cy="12" r="13" fill="#8a4c20"/><circle cx="24" cy="13" r="6" fill="#ffc9a0"/><circle cx="76" cy="13" r="6" fill="#e8a878"/><path d="M50 50c20 0 28 14 28 28S66 98 50 98 22 92 22 78s8-28 28-28z" fill="#a8642e"/><path d="M50 50c20 0 28 14 28 28S66 98 50 98z" fill="#8a4c20"/><circle cx="50" cy="29" r="29" fill="#b8743a"/><path d="M50 0a29 29 0 0 1 0 58z" fill="#9c5c28"/><ellipse cx="50" cy="40" rx="15" ry="12" fill="#ffdcb8"/><ellipse cx="50" cy="35" rx="6" ry="4.500" fill="#3a1c10"/><path d="M42 43c3 5 6 4 8 0 2 4 5 5 8 0" stroke="#3a1c10" stroke-width="2.800" fill="none" stroke-linecap="round"/><circle cx="35" cy="25" r="4.500" fill="#160f2b"/><circle cx="65" cy="25" r="4.500" fill="#160f2b"/><circle cx="33.500" cy="23.500" r="1.600" fill="#fff"/><circle cx="63.500" cy="23.500" r="1.600" fill="#fff"/><circle cx="16" cy="88" r="14" fill="#b8743a"/><circle cx="84" cy="88" r="14" fill="#9c5c28"/><circle cx="16" cy="89" r="7.500" fill="#ffc9a0"/><circle cx="84" cy="89" r="7.500" fill="#e8a878"/><g transform="rotate(-5 50 74)"><path d="M26 58h48v32H26z" fill="#fff"/><path d="M50 58h24v32H50z" fill="#dfe6ff"/><path d="M62 62h9v11h-9z" fill="#3a8bff"/><path d="M42 84c-17-11-8-20 0-12 8-8 17 1 0 12z" fill="#ff3d5a"/><path d="M58 79h12M58 85h9" stroke="#8f9bd0" stroke-width="2.800"/></g><circle cx="25" cy="70" r="9" fill="#b8743a"/><circle cx="75" cy="72" r="9" fill="#9c5c28"/>`,
  },
  trendy: {
    bg: [
      "#2f86e8",
      "#a8f0e0",
      '<path d="M0 58c50 4 84 36 160 42v76H0z" fill="#6fc85a"/><path d="M0 72c60 6 88 40 92 100h64C140 116 80 70 0 64z" fill="#f2d08a"/>',
    ],
    o: `${[
      [4, 30, 0.75],
      [12, 56, 1],
      [30, 87, 1.3],
    ]
      .map(
        ([x, y, k]) =>
          `<g transform="translate(${x} ${y}) scale(${k})"><path d="M-3-4v5h5M5-4v5h5" stroke="#ff7a2b" stroke-width="3" fill="none"/><path d="M-18-18c4 4 8 5 14 4 6-1 16-2 17 5 0 6-6 8-13 8-12 0-18-6-18-17z" fill="#ffd23d"/><path d="M-6-11c6-2 10 0 10 5-6 2-10 0-10-5z" fill="#ec9a1e"/><circle cx="8" cy="-22" r="9" fill="#ffd23d"/><path d="M15-24l9 3-9 4z" fill="#ff7a2b"/><circle cx="10" cy="-24" r="2.200" fill="#160f2b"/></g>`,
      )
      .join(
        "",
      )}<path d="M75 74v14M95 74v14" stroke="#ff7a2b" stroke-width="4.500"/><path d="M73 86c5 0 11 3 12 8H71zM93 86c5 0 11 3 12 8H91z" fill="#ff7a2b"/>${pad("translate(61 50) scale(.6)")}`,
  },
  pioneer: {
    bg: [
      "#04060f",
      "#2b3266",
      stars +
        '<circle cx="114" cy="42" r="13" fill="#3a8bff"/><path d="M104 38c6-8 13-6 13 0s-9 4-9 10zM118 48l7-2-5 7z" fill="#3ddc97"/><path d="M0 66c50-14 110-14 160 0v110H0z" fill="#aeb4cc"/><ellipse cx="32" cy="94" rx="12" ry="5" fill="#858cab"/><ellipse cx="130" cy="126" rx="13" ry="6" fill="#858cab"/><g transform="translate(124 84) rotate(16) scale(-.4 .3)"><path d="M0-46c16 0 24 14 22 32-1 12-6 18-6 28H-16c0-10-5-16-6-28-2-18 6-32 22-32zM-15 22h30c4 24-4 30-15 30s-19-6-15-30z" fill="#eef0fa" stroke="#eef0fa" stroke-width="8" stroke-linejoin="round" transform="translate(4 3)"/><path d="M0-46c16 0 24 14 22 32-1 12-6 18-6 28H-16c0-10-5-16-6-28-2-18 6-32 22-32zM-15 22h30c4 24-4 30-15 30s-19-6-15-30z" fill="#8f96b6"/><path d="M-18-32c9-4 27-4 36 0M-21-21c10-4 32-4 42 0M-21-10c10-4 32-4 42 0M-17 1c8-4 26-4 34 0M-15 27c8-3 22-3 30 0M-15 37c8-3 22-3 30 0M-10 47c6-2 14-2 20 0" stroke="#454c74" stroke-width="5.500" fill="none"/><path d="M0-46C-16-46-24-32-22-14c1 12 6 18 6 28M-15 22c-4 24 4 30 15 30" stroke="#343a5e" stroke-width="5" fill="none" stroke-linejoin="round"/></g>',
    ],
    o: `<g transform="translate(46 58) rotate(16) scale(1.060 .86)"><path d="M0-46c16 0 24 14 22 32-1 12-6 18-6 28H-16c0-10-5-16-6-28-2-18 6-32 22-32zM-15 22h30c4 24-4 30-15 30s-19-6-15-30z" fill="#eef0fa" stroke="#eef0fa" stroke-width="6" stroke-linejoin="round" transform="translate(4 3)"/><path d="M0-46c16 0 24 14 22 32-1 12-6 18-6 28H-16c0-10-5-16-6-28-2-18 6-32 22-32zM-15 22h30c4 24-4 30-15 30s-19-6-15-30z" fill="#8f96b6"/><path d="M-18-32c9-4 27-4 36 0M-21-21c10-4 32-4 42 0M-21-10c10-4 32-4 42 0M-17 1c8-4 26-4 34 0M-15 27c8-3 22-3 30 0M-15 37c8-3 22-3 30 0M-10 47c6-2 14-2 20 0" stroke="#454c74" stroke-width="5.500" fill="none"/><path d="M0-46C-16-46-24-32-22-14c1 12 6 18 6 28M-15 22c-4 24 4 30 15 30" stroke="#343a5e" stroke-width="5" fill="none" stroke-linejoin="round"/></g>`,
  },
} satisfies Record<string, Art>;
