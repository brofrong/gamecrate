import { cube, floor, stars } from "./kit";
import type { Art } from "./kit";

/** Отражение кота: сидит мордой к зрителю, ноль — середина пола под ним. */
const mirrorCat = (t: string) =>
  `<g transform="${t}"><path d="M-11 0c-5-14-1-24 5-28H6c6 4 10 14 5 28z" fill="#17121f"/><path d="M-13-35l-1-15 10 6h8l10-6-1 15c0 14-26 14-26 0z" fill="#241c30"/><ellipse cx="-6" cy="-35" rx="3.600" ry="4" fill="#ffe04a"/><ellipse cx="6" cy="-35" rx="3.600" ry="4" fill="#ffe04a"/><path d="M-6-38v6M6-38v6" stroke="#17121f" stroke-width="2"/></g>`;

/** Горящая стрелка вверх на круглой кнопке, радиус 11. */
const litArrow = (t: string, glow: string) =>
  `<g transform="${t}"><circle r="13" fill="#140a30"/><circle r="10.500" fill="${glow}"/><path d="M0-8l8 8H3.500v7h-7V0H-8z" fill="#fff"/></g>`;

/** Пара глаз: центры, радиус и сдвиг зрачка. */
const eyes = (
  x1: number,
  x2: number,
  y: number,
  r: number,
  dx: number,
  dy: number,
) =>
  [x1, x2]
    .map(
      (x) =>
        `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/><circle cx="${x + dx}" cy="${y + dy}" r="${r * 0.55}" fill="#160f2b"/>`,
    )
    .join("");

/** Кубик, который здоровается: рука вправо, ноль — центр куба. */
const greeter = (t: string) =>
  `<g transform="${t}"><path d="M-9 18v13M7 18v13" stroke="#1c2a7a" stroke-width="6" stroke-linecap="round"/><path d="M-13 33h6M3 33h7" stroke="#160f2b" stroke-width="6" stroke-linecap="round"/>${cube("scale(1.250 1.200)")}${eyes(-8, 11, 1, 5.5, 2, 0)}<path d="M-3 12q6 5 12-1" stroke="#160f2b" stroke-width="3" fill="none" stroke-linecap="round"/></g>`;

export const secrets = {
  konami: {
    bg: [
      "#2a0f6e",
      "#e0389a",
      '<path d="M0 116h160M0 130h160M0 148h160M80 100L30 176M80 100l50 76M80 100L-20 160M80 100l100 60" stroke="#ff9ae0" stroke-width="2.500" opacity=".5"/><g fill="#7ddcff"><path d="M34 60h6v6h-6zM124 52h6v6h-6zM72 26h6v6h-6z"/></g>',
    ],
    o: `<path d="M-4 86h108v50H-4z" fill="#3a2a9e"/><path d="M50 86h54v50H50z" fill="#281c7a"/><path d="M34 100h32v30H34z" fill="#140a30"/><path d="M42 106v11M58 106v11" stroke="#ffd166" stroke-width="5" stroke-linecap="round"/><path d="M7 21h86l13 57H-6z" fill="#3cc2e8"/><path d="M50 21h43l13 57H50z" fill="#1c86c8"/><path d="M12 26h76l11 48H1z" fill="#2b2a6e"/><path d="M50 26h38l11 48H50z" fill="#1f1c54"/><path d="M-6 78h112l-4 13H-2z" fill="#ffd166"/><path d="M50 78h56l-4 13H50z" fill="#e8a02e"/><ellipse cx="21" cy="62" rx="15" ry="9" fill="#120a30"/><ellipse cx="21" cy="60" rx="10" ry="5.500" fill="#5a58b8"/><path d="M21 59l3-34" stroke="#dfe6ff" stroke-width="7" stroke-linecap="round"/><circle cx="25" cy="13" r="15" fill="#ff5a6e"/><path d="M25-2a15 15 0 0 1 0 30z" fill="#d13b58"/><circle cx="19" cy="7" r="4" fill="#fff" opacity=".8"/>${litArrow("translate(53 39) scale(.900)", "#ffb52e")}${litArrow("translate(79 39) scale(.900)", "#ffb52e")}${litArrow("translate(54 62.500) rotate(180) scale(.900)", "#3ddc97")}${litArrow("translate(82 62.500) rotate(180) scale(.900)", "#3ddc97")}<path d="M54 15V5M67 15l4-9M80 16l7-8" stroke="#ffe04a" stroke-width="4" stroke-linecap="round"/>`,
  },
  knock: {
    bg: [
      "#3a2a8c",
      "#8f7af0",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".1"/>' +
        floor("#2a1a5e", "#3d2a80"),
    ],
    o: `<path d="M4 38l88 14v14H4z" fill="#140a26"/>${eyes(23, 45, 53, 8.5, 2.5, -2.5)}<path d="M4 60h88v38H4z" fill="#e8924a"/><path d="M48 60h44v38H48z" fill="#c46a2a"/><path d="M4 60h88v6H4z" fill="#ffb870"/><path d="M4 80h88" stroke="#9c4e1c" stroke-width="3"/><path d="M4 60h11v38H4zM81 60h11v38H81z" fill="#a85a20"/><path d="M-3 26l101 18-2 13L-5 39z" fill="#ffb870"/><path d="M48 35l50 9-2 13-50-9z" fill="#e08a40"/><path d="M34 14l-8-9M28 24l-13-3M88 24l12-5" stroke="#ffe04a" stroke-width="5" stroke-linecap="round"/><g transform="translate(61 15) rotate(16)"><path d="M-14-40h30v22h-30z" fill="#ff5a6e"/><path d="M2-40h14v22H2z" fill="#d13b58"/><rect x="-17" y="-22" width="36" height="8" rx="4" fill="#fff"/><path d="M-13-15h28c6 6 7 14 5 24h-38c-2-10-1-18 5-24z" fill="#ffc49a"/><path d="M4-15h11c6 6 7 14 5 24H4z" fill="#f0a878"/><g fill="#ffc49a" stroke="#c97a4a" stroke-width="2.200"><rect x="-19" y="2" width="11" height="20" rx="5.500"/><rect x="-9" y="3" width="11" height="21" rx="5.500"/><rect x="1" y="3" width="11" height="21" rx="5.500"/><rect x="11" y="2" width="10" height="19" rx="5"/></g></g>`,
  },
  "cold-feet": {
    bg: [
      "#1f9a98",
      "#a4efcf",
      '<g fill="#fff" opacity=".18"><path d="M30 0h10v132H30zM60 0h10v132H60zM90 0h10v132H90zM120 0h10v132h-10z"/></g>' +
        floor("#7a4326", "#9c5a34"),
    ],
    o: `<path d="M14-6h56v98H14z" fill="#fff"/><path d="M42-6h28v98H42z" fill="#d8defa"/><path d="M21 2h42v90H21z" fill="#1c1440"/><path d="M63 2l35-8v106L63 92z" fill="#c9702e"/><path d="M72 11l19-5v33l-19 3zM72 54l19-2v38l-19-4z" fill="#a3541f"/><path d="M25 98l-3-22h40l-3 22H46l-4-8-4 8z" fill="#c9601a"/><path d="M28 56h28c30 8 32 38 10 38H18C-4 94-2 64 28 56z" fill="#ff9a3d"/><path d="M42 56h14c30 8 32 38 10 38H42z" fill="#e67a22"/><path d="M28 93c-4-15 2-23 14-23s18 8 14 23z" fill="#ffe3bd"/><path d="M26 64L8 46M58 64l18-18" stroke="#ff9a3d" stroke-width="11" stroke-linecap="round"/><path d="M6 38v7M12 39v7M72 39v7M78 38v7" stroke="#b8541a" stroke-width="2.500" stroke-linecap="round"/><path d="M24 38l-2-25 14 10zM60 38l2-25-14 10z" fill="#ff9a3d"/><path d="M27 27l-1-6 6 4zM57 27l1-6-6 4z" fill="#ff8fa8"/><ellipse cx="42" cy="42" rx="20" ry="19" fill="#ff9a3d"/><path d="M42 23c11 0 20 8 20 19s-9 19-20 19z" fill="#f08a2c"/><path d="M42 24v7M35 25v6M49 25v6" stroke="#b8541a" stroke-width="3.500" stroke-linecap="round"/><circle cx="33" cy="41" r="7" fill="#fff"/><circle cx="51" cy="41" r="7" fill="#fff"/><circle cx="31" cy="42" r="3.500" fill="#160f2b"/><circle cx="53" cy="42" r="3.500" fill="#160f2b"/><path d="M38 47h8l-4 4z" fill="#c93350"/><path d="M70 18c5 6 7 9 5 13-2 3-8 3-10 0-2-4 0-7 5-13z" fill="#7ddcff"/><path d="M36 56c2-4 10-4 12 0" stroke="#7a3412" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  },
  oops: {
    bg: [
      "#4a5bd8",
      "#a8b8ff",
      '<path d="M46 20h68v112H46z" fill="#26315f"/><path d="M54 28h52v104H54z" fill="#ffd98a"/><path d="M54 132L20 176h120l-34-44z" fill="#ffe9b8" opacity=".5"/><circle cx="98" cy="84" r="3.500" fill="#a8660e"/>',
    ],
    o: `<ellipse cx="50" cy="88" rx="44" ry="7" fill="#160f2b" opacity=".3"/><path d="M50 40C30 46 12 62 4 84c14 4 22-6 30-12 2 8 0 14-2 20 14 0 20-10 22-20z" fill="#ffd93d"/><path d="M50 40c20 6 38 22 46 44-14 4-22-6-30-12-2 8 0 14 2 20-14 0-20-10-20-22z" fill="#f0b41e"/><path d="M46 44c-8 14-8 34-2 50 10-2 14-12 14-24s-2-20-6-28z" fill="#ffe97a"/><path d="M44 24h11l3 18-8 6-9-6z" fill="#ffd93d"/><path d="M44 18h11v8H44z" fill="#6b4a1a"/><g fill="#a8740e"><circle cx="24" cy="66" r="2"/><circle cx="76" cy="66" r="2.200"/><circle cx="49" cy="70" r="1.800"/></g>`,
  },
  asleep: {
    bg: ["#f0608c", "#ffd0a0", floor("#8a3a5c", "#a84a6e")],
    o: `<path d="M12-6h76a5 5 0 0 1 5 5v56H7V-1a5 5 0 0 1 5-5z" fill="#26315f"/><path d="M50-6h38a5 5 0 0 1 5 5v56H50z" fill="#1a2248"/><path d="M13 0h74v50H13z" fill="#123a4a"/><g fill="#6dffb0" font-family="Inter,sans-serif" font-size="17" font-weight="800"><text x="16" y="16">ыыыы</text><text x="16" y="32">ыы</text></g><path d="M-6 84h112l6 14h-124z" fill="#eef1ff"/><path d="M50 84h56l6 14H50z" fill="#bcc6f2"/><path d="M-3 88h8v6h-9zM58 88h9v6h-9zM71 88h9v6h-9zM84 88h9l1 6H84zM97 88h7l2 6h-9z" fill="#7a88c8"/><path d="M90 80c14 0 18-12 11-20" stroke="#6a7298" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M24 90C20 58 40 42 60 42c26 0 38 22 34 44 0 3-2 4-4 4z" fill="#8d95b8"/><path d="M62 42c25 1 36 23 32 44 0 3-2 4-4 4H70c8-14 6-34-8-48z" fill="#6a7298"/><path d="M50 44l4 10M62 43l2 11M74 47l-1 10" stroke="#565e84" stroke-width="4" stroke-linecap="round"/><path d="M8 62L4 40l16 9zM48 62l4-22-16 9z" fill="#8d95b8"/><path d="M11 54l-2-8 7 4zM46 54l1-8-7 4z" fill="#ffb0c0"/><ellipse cx="28" cy="68" rx="24" ry="19" fill="#a6aecf"/><path d="M28 72c8-6 17 0 15 7-4 9-26 9-30 0-2-7 7-13 15-7z" fill="#fff"/><path d="M12 65c2 5 8 5 10 0M34 65c2 5 8 5 10 0" stroke="#26315f" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M24 71h8l-4 4z" fill="#ff7a94"/><rect x="4" y="84" width="21" height="10" rx="5" fill="#fff"/><rect x="31" y="84" width="21" height="10" rx="5" fill="#e3e8ff"/>`,
  },
  "answer-42": {
    bg: [
      "#12082e",
      "#7a2f9e",
      stars +
        '<circle cx="38" cy="140" r="26" fill="#ff8a5a"/><path d="M4 134c20 8 44 8 60 0l-1 8c-18 6-40 6-54 0z" fill="#ffc48a"/>',
    ],
    o: `<path d="M84 26C74 20 66 8 70-2c9 0 16 6 18 13 4-7 13-10 20-6-1 12-10 20-18 22z" fill="#3a8bff"/><path d="M88 11c4-7 13-10 20-6-1 12-10 20-18 22z" fill="#2563cc"/><path d="M-6 52C-6 30 14 20 40 22c20 2 34 12 46-2l8 6c0 34-22 60-56 60C8 86-6 72-6 52z" fill="#4a9cff"/><path d="M86 20l8 6c0 34-22 60-56 60-6 0-12-1-17-2C60 80 80 56 86 20z" fill="#2f6fe0"/><path d="M-6 56c10 8 28 10 50 6-2 14-12 22-24 22C4 80-6 70-6 56z" fill="#e8f2ff"/><path d="M4 66c6 3 12 4 18 4M10 76c5 1 10 2 15 1" stroke="#a8c4f0" stroke-width="3" stroke-linecap="round" fill="none"/><path d="M-6 56c10 8 24 10 36 4" stroke="#1c4aa8" stroke-width="3" fill="none" stroke-linecap="round"/><circle cx="17" cy="44" r="6.500" fill="#fff"/><circle cx="15" cy="44" r="3.800" fill="#160f2b"/><path d="M54 78c0 10 6 18 16 21 4-10-1-20-8-27z" fill="#2563cc"/><path d="M34 80v7M42 81v7M50 80v7M58 79v7M66 76v7" stroke="#fff3d0" stroke-width="4" stroke-linecap="round"/><path d="M30 17c12-4 26-1 36 6l4 53c-12 6-26 7-39 4z" fill="#fff3d0"/><path d="M50 17c6 1 11 3 16 6l4 53c-5 3-11 4-17 5z" fill="#ecd6a8"/><path d="M31 55c13 2 26 1 38-4l.6 8c-12 5-25 6-38.600 4zM31 67c13 2 26 1 38.700-4l.3 5c-12 5-26 6-39 4z" fill="#ff5a6e"/><path d="M30 25c13-3 26-1 36.600 6l.4 5c-11-6-24-8-37-5z" fill="#ff5a6e"/>`,
  },
  fuse: {
    bg: [
      "#c42c3a",
      "#ffb84d",
      '<path d="M0 134h160v42H0z" fill="#26202e"/><path d="M8 134h20l-14 16H-6zM48 134h20l-14 16H34zM88 134h20l-14 16H74zM128 134h20l-14 16h-20z" fill="#ffd166"/>',
    ],
    o: `<g fill="none" stroke-width="7"><path d="M12 62C2 40 22 24 14-20" stroke="#3cc2ff"/><path d="M27 62c-5-22 7-40 2-84" stroke="#ffe04a"/><path d="M43 62c4-20-2-40 3-86" stroke="#3ddc97"/></g><rect x="-2" y="58" width="94" height="40" rx="7" fill="#5a6494"/><path d="M46 58h39a7 7 0 0 1 7 7v26a7 7 0 0 1-7 7H46z" fill="#3d4670"/><path d="M5 53h14v9H5zM21 53h14v9H21zM37 53h14v9H37z" fill="#1a2040"/><rect x="6" y="66" width="60" height="26" rx="4" fill="#1a0a10"/><text x="36" y="87" text-anchor="middle" font-size="24" font-weight="700" fill="#ff4d5a" font-family="ui-monospace,Menlo,monospace" textLength="50">0:07</text><circle cx="79" cy="79" r="7" fill="#ff3d5a"/><circle cx="77" cy="77" r="2.200" fill="#fff" opacity=".8"/><g transform="translate(66 26) rotate(-6)"><path d="M4-3C16-18 28-15 42-15" stroke="#1c3fa8" stroke-width="12" fill="none" stroke-linecap="round"/><path d="M4 3C16 18 28 16 40 18" stroke="#4a86ff" stroke-width="12" fill="none" stroke-linecap="round"/><path d="M9 7L-3 14c-12 5-23 1-29-8L-4 1l8-8z" fill="#f3f4ff"/><path d="M9-7L-3-14c-12-5-23-1-29 8L-4-1l8 8z" fill="#b3bfec"/><path d="M-32-6L-4-1M-32 6L-4 1" stroke="#7a86b8" stroke-width="2.500"/><circle cx="3" cy="0" r="6" fill="#4a5478"/><circle cx="2" cy="-1" r="2" fill="#dfe6ff"/></g>`,
  },
  "deja-vu": {
    bg: [
      "#0c4a44",
      "#4fe0a0",
      '<path d="M34 0h12v130H34zM74 0h12v130H74zM114 0h12v130h-12z" fill="#fff" opacity=".07"/>' +
        floor("#0f3a38", "#17544e"),
    ],
    o: `<path d="M10 72L2 98M28 74l6 22M90 72l8 26M72 74l-6 22" stroke="#a8660e" stroke-width="6" stroke-linecap="round"/><ellipse cx="18" cy="36" rx="27" ry="42" fill="#ffc83d"/><ellipse cx="82" cy="36" rx="27" ry="42" fill="#d98a12"/><ellipse cx="18" cy="36" rx="21" ry="36" fill="#c4f2ff"/><ellipse cx="82" cy="36" rx="21" ry="36" fill="#9adcf5"/><path d="M2 26C5 10 12 3 20 2L4 44zM66 26C69 10 76 3 84 2L68 44z" fill="#fff" opacity=".7"/>${mirrorCat("translate(17 64)")}${mirrorCat("translate(83 64)")}<path d="M60 94c20 5 28-6 20-17" stroke="#17121f" stroke-width="7" fill="none" stroke-linecap="round"/><path d="M35 98c-5-16 0-26 7-31h16c7 5 12 15 7 31z" fill="#17121f"/><path d="M37 58L35 38l12 8h6l12-8-2 20c0 15-26 15-26 0z" fill="#2a2140"/><path d="M50 74v16" stroke="#4a3d68" stroke-width="3" stroke-linecap="round"/>`,
  },
  "off-and-on": {
    bg: [
      "#ffc02e",
      "#ffeb9a",
      '<g fill="#fff" opacity=".3"><path d="M20 0h14v176H20zM62 0h14v176H62zM104 0h14v176h-14z"/></g>',
    ],
    o: `<rect x="-4" y="2" width="76" height="76" rx="15" fill="#fff"/><path d="M34 2h23a15 15 0 0 1 15 15v46a15 15 0 0 1-15 15H34z" fill="#d5dcfa"/><circle cx="34" cy="40" r="30" fill="#aab6e8"/><circle cx="34" cy="42" r="27" fill="#eef1ff"/><path d="M29 11h10v9H29zM29 64h10v8H29z" fill="#8a95c8"/><circle cx="22" cy="40" r="7" fill="#26315f"/><circle cx="46" cy="40" r="7" fill="#26315f"/><g transform="translate(71 72) rotate(42) scale(.9)"><path d="M-38-6h16M-38 7h16" stroke="#7a86b8" stroke-width="5.500" stroke-linecap="round"/><path d="M-26-10l14-4h20v29h-20l-14-4z" fill="#26315f"/><path d="M28-15h40v32H28z" fill="#5535e6"/><path d="M28 1h40v16H28z" fill="#3f22b8"/><rect x="24" y="-18" width="9" height="38" rx="4" fill="#fff"/><path d="M-6-20h20c8 0 10 6 14 7v28H2c-6 0-8-4-8-10z" fill="#ffc49a"/><rect x="-24" y="-22" width="36" height="12" rx="6" fill="#ffd9ba"/><g stroke="#c97a4a" stroke-width="2"><rect x="-13" y="-7" width="11" height="28" rx="5.500" fill="#ffc49a"/><rect x="-3" y="-7" width="11" height="29" rx="5.500" fill="#ffc49a"/><rect x="7" y="-7" width="11" height="27" rx="5.500" fill="#f0a878"/></g></g>`,
  },
  lost: {
    bg: [
      "#2aa5d8",
      "#ffe7b0",
      '<circle cx="42" cy="60" r="15" fill="#fff3c0"/><path d="M0 122c30-20 60-16 84-4s50 8 76-6v64H0z" fill="#f0a850"/><path d="M0 142c40-14 70-10 160-4v38H0z" fill="#d98434"/>',
    ],
    o: `<path d="M39-8h13v106H39z" fill="#9c5a2c"/><path d="M47-8h5v106h-5z" fill="#6e3a18"/><path d="M28 100c5-9 30-9 36 0z" fill="#c9742a"/><g transform="rotate(-10 46 10)"><path d="M32-1h44l15 12-15 12H32z" fill="#ff5a6e"/><path d="M32 11h59L76 23H32z" fill="#d13b58"/></g><g transform="rotate(8 46 32)"><path d="M60 20H12L-3 32l15 12h48z" fill="#ffd93d"/><path d="M60 32H-3l15 12h48z" fill="#e8a81e"/></g><g transform="translate(57 50) rotate(24)"><path d="M-20-10h38l14 10-14 10h-38z" fill="#4a86ff"/><path d="M-20 0h52L18 10h-38z" fill="#2c5fd0"/></g><g transform="translate(36 66) rotate(-34)"><path d="M20-10h-34L-28 0l14 10h34z" fill="#9a6bff"/><path d="M20 0h-48l14 10h34z" fill="#6f3fd8"/></g><path d="M62 82h-3c-4 0-6-3-6-9M84 86h5c5 0 7-4 7-12" stroke="#2f9a58" stroke-width="8" fill="none" stroke-linecap="round"/><path d="M61 100V73a12.500 12.500 0 0 1 25 0v27z" fill="#46c274"/><path d="M74 60.500A12.500 12.500 0 0 1 86 73v27H74z" fill="#2f9a58"/><path d="M50 102c6-8 42-8 48 0z" fill="#c9742a"/>${eyes(69, 79, 74, 4.8, -1.5, -1)}<path d="M70 86q4-4 8 0" stroke="#0f3a24" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  },
  traveller: {
    bg: [
      "#7a1f8c",
      "#ff9a6a",
      '<g fill="#fff" opacity=".35"><path d="M20 66a9 9 0 0 1 9-9 13 13 0 0 1 24 2 8 8 0 0 1 2 15H26zM112 46a8 8 0 0 1 9-7 11 11 0 0 1 20 3 7 7 0 0 1 1 12h-26z"/></g>' +
        floor("#4a1a5e", "#6b2a7e"),
    ],
    o: `<path d="M30 76v16M52 76v16" stroke="#26315f" stroke-width="7" stroke-linecap="round"/><path d="M20 96h13M45 96h13" stroke="#fff" stroke-width="7" stroke-linecap="round"/><path d="M80 60V46h16v14" stroke="#dfe6ff" stroke-width="4" fill="none"/><rect x="71" y="58" width="34" height="36" rx="6" fill="#ffd166"/><path d="M88 58h11a6 6 0 0 1 6 6v24a6 6 0 0 1-6 6H88z" fill="#e8a02e"/><path d="M79 64v24M97 64v24" stroke="#a8660e" stroke-width="3" stroke-linecap="round"/><circle cx="79" cy="96" r="4" fill="#26315f"/><circle cx="98" cy="96" r="4" fill="#26315f"/><circle cx="41" cy="42" r="37" fill="#4ab8ff"/><path d="M41 5a37 37 0 0 1 0 74z" fill="#1f56b8"/><path d="M14 17c8-8 16-11 27-12v10l-9 4 4 8-10 8-8-3-6 6-6-2c1-8 3-14 8-19zM8 58l10-4 14 6 4 12-6 5C20 74 12 68 8 58z" fill="#5fd67a"/><path d="M46 5c14 2 24 10 29 23l-12 2-8-8-10 1zM58 56l16-2c-4 10-10 17-20 22l-4-10z" fill="#2a9a68"/><circle cx="28" cy="42" r="9" fill="#fff"/><circle cx="30" cy="43" r="4.800" fill="#160f2b"/><path d="M45 42q9 8 18 0" stroke="#0a1a4a" stroke-width="4.500" fill="none" stroke-linecap="round"/><path d="M35 60q6 5 13 0" stroke="#0a1a4a" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M3 40C2-14 80-14 79 40" stroke="#ff3d6a" stroke-width="7" fill="none"/><rect x="-5" y="30" width="14" height="27" rx="7" fill="#ff5a80"/><rect x="73" y="30" width="14" height="27" rx="7" fill="#c42250"/><path d="M72 62q12 2 14-14" stroke="#1f56b8" stroke-width="6" fill="none" stroke-linecap="round"/><circle cx="87" cy="47" r="5.500" fill="#4ab8ff"/>`,
  },
  "own-guest": {
    bg: [
      "#a8324a",
      "#ffb27a",
      '<g fill="#fff" opacity=".12"><path d="M34 40l10 12-10 12-10-12zM68 14l10 12-10 12-10-12zM68 66l10 12-10 12-10-12z"/></g>' +
        floor("#6b2430", "#8f3a40"),
    ],
    o: `<path d="M47-6l55 14v82l-55 9z" fill="#ffc83d"/><path d="M76 1.500L102 8v82l-26 4.300z" fill="#d98a12"/><path d="M54 3l41 10v71l-41 7z" fill="#a8e4fa"/><path d="M54 77l41-6v13l-41 7z" fill="#b87a90"/><path d="M54 40L82 10l9 2-37 44z" fill="#fff" opacity=".65"/>${greeter("translate(77 53) scale(-.78 .92)")}<path d="M54 3l41 10v71l-41 7z" fill="#c4f2ff" opacity=".3"/>${greeter("translate(17 55) scale(1.150 1.120)")}<path d="M36 65q6 5 13 2" stroke="#5535e6" stroke-width="7" fill="none" stroke-linecap="round"/><path d="M57 67q5 1 9-3" stroke="#7a78ea" stroke-width="6" fill="none" stroke-linecap="round"/><rect x="45" y="59" width="16" height="13" rx="6" fill="#7ddcff"/><path d="M52 60l-3 6M57 60l-3 6" stroke="#2a6fd8" stroke-width="2.500" stroke-linecap="round"/>`,
  },
  "patch-reader": {
    bg: [
      "#117a78",
      "#5fd0a8",
      '<path d="M0 44h160M0 86h160M0 128h160" stroke="#0a5a60" stroke-width="3.500" opacity=".6"/><path d="M60 44v42M112 86v42M52 128v48M100 0v44" stroke="#0a5a60" stroke-width="3" opacity=".6"/><circle cx="80" cy="150" r="5" fill="#dfe6ff"/><path d="M77 150h6" stroke="#5a6494" stroke-width="2"/>',
    ],
    o: `<g transform="translate(9.500 -3) scale(.810 1)"><path d="M5 8L29-2v92L5 100z" fill="#dce3fa"/><path d="M29-2h42v92H29z" fill="#fff"/><path d="M71-2l24 10v92L71 90z" fill="#c3cdf0"/><path d="M11 21l12-5M11 32l12-5M11 43l12-5M77 16l12 5M77 27l12 5M77 38l12 5" stroke="#7a88c8" stroke-width="3.500" stroke-linecap="round"/><g transform="translate(9 1) scale(.830 .800)"><path d="M29 12h28v35H29z" fill="#8f4a1c"/><path d="M29 12h14v35H29z" fill="#ffb45a"/><path d="M46 23h8M46 34h8" stroke="#ffb45a" stroke-width="3"/><path d="M26 6h34v6H26zM30 47h5v5h-5zM51 47h5v5h-5z" fill="#6e3512"/><path d="M39 26v7" stroke="#8f4a1c" stroke-width="3"/><path d="M61 17l11 4v33l-11-4z" fill="#e58f34"/><path d="M73 7h-6V1l-8 8.500 8 8.500v-6h6z" fill="#3a6bff"/></g></g><path d="M6 66L-4 43q-1-6 6-7M94 66l10-23q1-6-6-7" stroke="#8a1a3c" stroke-width="6" fill="none" stroke-linecap="round"/><circle cx="24" cy="73" r="19" fill="#a8e6fa" opacity=".85"/><circle cx="76" cy="73" r="19" fill="#a8e6fa" opacity=".85"/><path d="M12 73l12-12h8L14 80zM64 73l12-12h8L66 80z" fill="#fff"/><circle cx="24" cy="73" r="19" fill="none" stroke="#ff4d6a" stroke-width="7"/><circle cx="76" cy="73" r="19" fill="none" stroke="#d12f52" stroke-width="7"/><path d="M42 69q8-8 16 0" stroke="#d12f52" stroke-width="7" fill="none"/>`,
  },
} satisfies Record<string, Art>;
