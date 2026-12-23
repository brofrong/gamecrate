import { floor, spark, stars } from "./kit";
import type { Art } from "./kit";

/** Медаль без ленты: центр в нуле, радиус 13. */
const disc = (t: string, a = "#ffd866", b = "#eda31c") =>
  `<g transform="${t}"><circle r="13" fill="${b}"/><path d="M0-13a13 13 0 0 0 0 26z" fill="${a}"/><path d="M0-8L2.1-2.7 7.7-2.5 3.3 1 4.7 6.5 0 3.4-4.7 6.5-3.3 1-7.7-2.5-2.1-2.7z" fill="#fff6d0"/></g>`;

/** Медаль на ленте: лента уходит вверх до -30. */
const medal = (
  t: string,
  a = "#ffd866",
  b = "#eda31c",
  r = "#ff4f68",
  d = "#c42e50",
) =>
  `<g transform="${t}"><path d="M11-30H2L-7-8H3z" fill="${d}"/><path d="M-11-30h9L7-8H-3z" fill="${r}"/>${disc("", a, b)}</g>`;

/** Кубок: чаша, ручки и подставка, от -16 до 20 по высоте. */
const cup = (t: string, a = "#ffd866", b = "#eda31c") =>
  `<g transform="${t}"><path d="M-11-11h-7c0 9 4 14 11 14M11-11h7c0 9-4 14-11 14" fill="none" stroke="${b}" stroke-width="4"/><path d="M-3 4h6v9h7v7h-20v-7h7z" fill="${b}"/><path d="M-13-16h26c0 16-4 24-13 24s-13-8-13-24z" fill="${a}"/><path d="M0-16h13c0 16-4 24-13 24z" fill="${b}"/><path d="M-8-12c0 7 1 11 4 14" fill="none" stroke="#fff6d0" stroke-width="3" stroke-linecap="round"/></g>`;

/** Костяшка домино с медалью: стоит на правом нижнем углу (`x`, 92), наклон `r` градусов. */
const tile = (x: number, r: number) =>
  `<g transform="translate(${x} 92) rotate(${r})"><rect x="-28" y="-59" width="25" height="59" rx="4" fill="#2a1a80"/><rect x="-25" y="-62" width="25" height="62" rx="4" fill="#5b3fe0"/><path d="M-17.5-62h10v14h-10z" fill="#ff4f68"/><circle cx="-12.5" cy="-42" r="10" fill="#ffd866"/><path d="M-12.5-52a10 10 0 0 1 0 20z" fill="#eda31c"/><path transform="translate(-12.5 -42) scale(.8)" d="M0-8L2.1-2.7 7.7-2.5 3.3 1 4.7 6.5 0 3.4-4.7 6.5-3.3 1-7.7-2.5-2.1-2.7z" fill="#fff6d0"/><path d="M-22-26h19" stroke="#2a1a80" stroke-width="3"/><g fill="#fff"><circle cx="-18.5" cy="-18" r="2.8"/><circle cx="-12.5" cy="-12.5" r="2.8"/><circle cx="-6.5" cy="-7" r="2.8"/></g></g>`;

export const steam = {
  "got-one": {
    bg: [
      "#1a93cc",
      "#c8f3e8",
      '<path d="M0 116h160v60H0z" fill="#0f6f9c"/><path d="M0 116h160v5H0z" fill="#5fc4dc"/><path d="M34 142h22M70 150h26M104 138h20" stroke="#3a9cc4" stroke-width="4" stroke-linecap="round"/>',
    ],
    o: `<path d="M44 64C58 34 68-4 92 2" fill="none" stroke="#6b3a1c" stroke-width="4.5" stroke-linecap="round"/><path d="M92 2v16" stroke="#fff" stroke-width="2.5"/>${medal("translate(92 52) scale(1.35)")}<path d="M10 72c-2-22 4-36 20-36s24 14 22 36z" fill="#ffc83d"/><path d="M32 36c14 1 22 15 20 36H36z" fill="#e39a1a"/><path d="M20 24h26c4 14-2 24-13 24S18 38 20 24z" fill="#ffcf9e"/><path d="M44 28c8-1 9 8 1 8z" fill="#f0a878"/><path d="M18 30c4 4 8 6 14 5 4-2 8 0 13 2 2 12-6 18-14 17S17 44 18 30z" fill="#f3f4ff"/><circle cx="38" cy="27" r="2.6" fill="#26315f"/><path d="M6 27c8-2 10-8 12-14 3-10 24-11 28 0 2 5 5 8 12 9l-1 4c-18-3-34-2-50 5z" fill="#ffd866"/><path d="M34 6c6 0 10 2 12 7 2 5 5 8 12 9l-1 4-19-2z" fill="#eda31c"/><path d="M28 56l24-2" stroke="#ffd866" stroke-width="11" stroke-linecap="round"/><circle cx="54" cy="53" r="6" fill="#ffcf9e"/><path d="M-10 68h78l-9 22H2c-7-3-11-12-12-22z" fill="#c9693a"/><path d="M32 68h36l-9 22H32z" fill="#9c4a28"/><path d="M-11 66h80v7h-80z" fill="#f3e3c8"/><path d="M-10 90h14M12 92h34M54 90h16M80 86h24" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M92 71v5M80 68v4M104 68v4" stroke="#bfeaff" stroke-width="4" stroke-linecap="round"/>`,
  },
  magpie: {
    bg: [
      "#4fae7c",
      "#f0f7a8",
      '<path d="M0 134c50-10 110-4 160-14v14c-50 10-110 6-160 16z" fill="#7a4a2a"/><g fill="#2f8a5a"><path d="M20 60c14-12 24-8 30-2-10 8-20 10-30 2zM52 34c4-14 14-16 24-14-4 12-12 18-24 14zM124 122c4-14 12-18 22-16-2 12-10 18-22 16z"/></g>',
    ],
    o: `<path d="M66 50L106 6l9 10-34 48z" fill="#1d2f7a"/><path d="M74 54L115 16l3 11-36 37z" fill="#2f7ae0"/><path d="M25 26C18 50 28 74 52 74s36-10 34-22C80 40 60 34 50 20z" fill="#191a2e"/><path d="M27 42c-3 16 6 32 22 32 8-10 2-26-8-32z" fill="#fff"/><path d="M46 40c12-6 34 2 42 18-14 8-36 4-42-18z" fill="#2f7ae0"/><path d="M50 36c10-2 20 2 26 8-10 4-20 2-26-8z" fill="#fff"/><circle cx="36" cy="20" r="15" fill="#191a2e"/><path d="M24 14L2 23l24 6z" fill="#4a4d68"/><path d="M4 23h22v3z" fill="#191a2e"/><circle cx="33" cy="16" r="5" fill="#fff"/><circle cx="31.5" cy="16.5" r="2.8" fill="#191a2e"/>${medal("translate(9 50) scale(.9)")}${disc("translate(88 64) rotate(12)", "#f3f6ff", "#aab6e0")}${disc("translate(28 68) rotate(-12)", "#ffc08a", "#d97a3c")}${disc("translate(62 68)")}<path d="M0 72c30 8 70 8 100 0-2 18-20 28-50 28S2 90 0 72z" fill="#a8683a"/><path d="M50 78c18 0 36-2 50-6-2 18-20 28-50 28z" fill="#7d4726"/><path d="M-6 74l34 10M12 90l36-6M40 94l36-12M62 92l30-6M74 82l32-12M2 82l26 12" stroke="#d9a066" stroke-width="3.5" stroke-linecap="round"/>`,
  },
  chest: {
    bg: [
      "#35135c",
      "#b8407e",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#ffd166" opacity=".2"/>' +
        floor("#5a1c50", "#7a2a68"),
    ],
    o: `<path d="M10 34h80v26H10z" fill="#3a1a10"/><g transform="rotate(-9 50 24)"><path d="M6 28V16C6-6 94-6 94 16v12z" fill="#c9733a"/><path d="M50-.5c24 0 44 4 44 16.5v12H50z" fill="#9c4f24"/><path d="M18 3h10v25H18zM72 3h10v25H72z" fill="#ffd166"/><path d="M4 22h92v8H4z" fill="#eda31c"/></g>${cup("translate(18 46) rotate(-24)", "#e6ecff", "#a9b6e0")}${cup("translate(86 42) rotate(22)", "#ffc08a", "#d97a3c")}${cup("translate(51 42) scale(1.15)")}<path d="M6 58h88v32a6 6 0 0 1-6 6H12a6 6 0 0 1-6-6z" fill="#c9733a"/><path d="M50 58h44v32a6 6 0 0 1-6 6H50z" fill="#9c4f24"/><path d="M18 58h10v38H18zM72 58h10v38H72z" fill="#ffd166"/><path d="M4 56h92v8H4z" fill="#eda31c"/><path d="M4 56h46v8H4z" fill="#ffd866"/><path d="M40 60h20v14c0 6-4 10-10 10s-10-4-10-10z" fill="#e6ecff"/><path d="M50 60h10v14c0 6-4 10-10 10z" fill="#a9b6e0"/><circle cx="50" cy="69" r="3.5" fill="#26315f"/><path d="M48.5 70h3l1.5 8h-6z" fill="#26315f"/>`,
  },
  combo: {
    bg: ["#ff7a3d", "#ffd166", floor("#c4502e", "#e06a3c")],
    o: `<path d="M0 40l8 7M-9 54l9 4M16 26l6 9" stroke="#fff" stroke-width="4.5" stroke-linecap="round"/>${tile(111, 0)}${tile(64.8, 20)}${tile(9.3, 46)}`,
  },
  almost: {
    bg: [
      "#0f7f74",
      "#a8f0c8",
      '<path d="M0 124L160 90v86H0z" fill="#0c6e62" opacity=".5"/><path d="M83 36l43-5a5 5 0 0 1 5 4l5 43" fill="none" stroke="#fff" stroke-width="3.5" stroke-dasharray="7 6" stroke-linecap="round" opacity=".8"/>',
    ],
    o: `<g transform="rotate(-6 50 50)"><path d="M10 6h44v48h48v44c0 3-2 5-5 5H10c-3 0-5-2-5-5V11c0-3 2-5 5-5z" fill="#1b1d5e"/><path d="M50 49h18c3.5 0 2-3 1-5a8 8 0 1 1 10 0c-1 2-2.5 5 1 5h18v44c0 3-2 5-5 5H50z" fill="#ff4f6e"/><path d="M88 49h10v44c0 3-2 5-5 5H50v-9h33c3 0 5-2 5-5z" fill="#cc2f56"/><path d="M1 49h19c3.5 0 2-3 1-5a8 8 0 1 1 10 0c-1 2-2.5 5 1 5h18v18c0 3.5 3 2 5 1a8 8 0 1 1 0 10c-2-1-5-2.5-5 1v19H6c-3 0-5-2-5-5z" fill="#ffc83d"/><path d="M1 89h49v9H6c-3 0-5-2-5-5z" fill="#e0921a"/><path d="M6 1h44v18c0 3.5 3 2 5 1a8 8 0 1 1 0 10c-2-1-5-2.5-5 1v18H32c-3.5 0-2-3-1-5a8 8 0 1 0-10 0c1 2 2.5 5-1 5H1V6c0-3 2-5 5-5z" fill="#5b8cff"/><path d="M6 1h44v6H7v42H1V6c0-3 2-5 5-5z" fill="#a4c4ff"/><circle cx="18" cy="19" r="6.5" fill="#fff"/><circle cx="34" cy="19" r="6.5" fill="#fff"/><circle cx="20.8" cy="19.5" r="3.3" fill="#160f2b"/><circle cx="36.8" cy="19.5" r="3.3" fill="#160f2b"/><circle cx="16" cy="66" r="6.5" fill="#fff"/><circle cx="32" cy="66" r="6.5" fill="#fff"/><circle cx="18" cy="63.6" r="3.3" fill="#160f2b"/><circle cx="34" cy="63.6" r="3.3" fill="#160f2b"/><circle cx="74" cy="65" r="6.5" fill="#fff"/><circle cx="89" cy="65" r="6.5" fill="#fff"/><circle cx="73.5" cy="62" r="3.3" fill="#160f2b"/><circle cx="88.5" cy="62" r="3.3" fill="#160f2b"/><path d="M19 81c3-4 8-4 11 0M77 79c3-4 8-4 11 0" fill="none" stroke="#160f2b" stroke-width="3" stroke-linecap="round"/></g>`,
  },
  platinum: {
    bg: [
      "#c42a4e",
      "#ff8f80",
      '<path d="M0 0h32v32H0zM64 0h32v32H64zM128 0h32v32h-32zM32 32h32v32H32zM96 32h32v32H96zM0 64h32v32H0zM64 64h32v32H64zM128 64h32v32h-32zM32 96h32v32H32zM96 96h32v32H96zM0 128h32v32H0zM64 128h32v32H64zM128 128h32v32h-32z" fill="#fff" opacity=".2"/>',
    ],
    o: `<path d="M-9 16v17c0 6 2 9 6 10v41c0 6 8 6 8 0V43c4-1 6-4 6-10V16H7v15H4V16H-2v15h-3V16z" fill="#e6ecff"/><path d="M1 16h3v15h3V16h4v17c0 6-2 9-6 10v41c0 3-2 4-4 4z" fill="#a9b6e0"/><path d="M96 14c12 2 16 22 13 42h-5v28c0 6-8 6-8 0z" fill="#e6ecff"/><path d="M101 16c8 6 11 22 8 40h-5v28c0 3-1 4-3 4z" fill="#a9b6e0"/><circle cx="54" cy="56" r="38" fill="#7a1a3e"/><circle cx="52" cy="51" r="38" fill="#f6f8ff"/><path d="M52 13a38 38 0 0 1 0 76z" fill="#cdd6f2"/><circle cx="52" cy="51" r="28" fill="#aab8e4"/><circle cx="53" cy="53" r="26" fill="#e6ecff"/><g transform="translate(52 52) scale(3)"><path d="M0-8L2.1-2.7 7.7-2.5 3.3 1 4.7 6.5 0 3.4-4.7 6.5-3.3 1-7.7-2.5-2.1-2.7z" fill="#4a7cf5"/><path d="M0-8V3.4L-4.7 6.5-3.3 1-7.7-2.5-2.1-2.7z" fill="#8fd4ff"/></g><path d="M21 42c3-11 10-18 19-22" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round"/>${spark(80, 22, 2.6)}${spark(26, 80, 1.8)}`,
  },
  "rare-gem": {
    bg: [
      "#ffc22e",
      "#ffeeb0",
      '<path d="M80 80L20 0h26zM80 80l60-80h-26zM80 80L0 84V52zM80 80l80 4V52z" fill="#fff" opacity=".4"/><path d="M0 122h160v54H0z" fill="#1c86c8"/><path d="M0 122h160v5H0z" fill="#7cd4f5"/><path d="M34 138h18M108 138h20" stroke="#7cd4f5" stroke-width="4" stroke-linecap="round"/>',
    ],
    o: `<path d="M-18 96L-2 76M118 96l-16-20" stroke="#e0344e" stroke-width="20"/><path d="M36 98c4 7 5 9 5 11a5 5 0 0 1-10 0c0-2 1-4 5-11zM62 100c4 7 5 9 5 11a5 5 0 0 1-10 0c0-2 1-4 5-11z" fill="#8fe4ff"/><path d="M-1 64v16c0 26 102 26 102 0V64z" fill="#b8692e"/><path d="M50 64h51v16c0 13-25 19-51 19z" fill="#8a4a20"/><path d="M3 85c14 14 80 14 94 0" fill="none" stroke="#e8a25a" stroke-width="3.5"/><ellipse cx="50" cy="64" rx="51" ry="20" fill="#f0b46a"/><ellipse cx="50" cy="65" rx="45" ry="15.5" fill="#2a6a9a"/><path d="M12 58l32 22M24 53l36 27M76 53L40 80M88 58L56 80M6 66l22 11M94 66L72 77" stroke="#dfe8ff" stroke-width="2.2"/><g transform="rotate(9 50 66)"><path d="M33-6h34l21 22-38 56-38-56z" fill="#4fc8ff"/><path d="M33-6h17L35 16H12z" fill="#c8f8ff"/><path d="M50-6L35 16h30z" fill="#fff"/><path d="M50-6h17l21 22H65z" fill="#8ee6ff"/><path d="M12 16h23l15 56z" fill="#9aeaff"/><path d="M35 16h30L50 72z" fill="#4fc0ff"/><path d="M65 16h23L50 72z" fill="#2a78e0"/></g><path d="M16 69c0-10 17-11 19 0 0 7-19 7-19 0z" fill="#a89a94"/><path d="M64 70c0-11 19-11 20 0 0 7-20 7-20 0z" fill="#8a7a76"/><path d="M31 73c0-12 22-13 24 0 0 8-24 8-24 0z" fill="#8a7a76"/><path d="M50 74c0-10 18-10 19 0 0 7-19 7-19 0z" fill="#c8bab0"/><path d="M-9 72c0-13 20-15 22-5 1 6-7 7-10 8 3 5 0 13-6 13s-6-8-6-16z" fill="#ffcf9e"/><path d="M109 72c0-13-20-15-22-5-1 6 7 7 10 8-3 5 0 13 6 13s6-8 6-16z" fill="#e8ab78"/><path d="M-4 78v11M2 79v9" stroke="#d98a5a" stroke-width="2.2" stroke-linecap="round"/><path d="M104 78v11M98 79v9" stroke="#b0703c" stroke-width="2.2" stroke-linecap="round"/>${spark(98, 32, 1.7)}${spark(3, 36, 1.3)}`,
  },
  bat: {
    bg: [
      "#101546",
      "#4a62d0",
      stars +
        '<path d="M42 104a17 17 0 1 0 14 26 15 15 0 0 1-14-26z" fill="#ffe7a0"/>',
    ],
    o: `${medal("translate(50 86) scale(1.4)")}<path d="M46 32C38 12 18 2-10 8c6 10 6 22 2 38 8-8 16-6 22 4 6-8 16-6 22 6z" fill="#b48cff"/><path d="M54 32c8-20 28-30 56-24-6 10-6 22-2 38-8-8-16-6-22 4-6-8-16-6-22 6z" fill="#7a48d0"/><path d="M42 32L-6 10M40 38L14 48M58 32l48-22M60 38l26 10" stroke="#5a2fb0" stroke-width="2.5" stroke-linecap="round"/><path d="M35 18L32-6l13 9h10L68-6l-3 24c5 20 0 32-15 32S30 38 35 18z" fill="#9468ea"/><path d="M50 3h5L68-6l-3 24c5 20 0 32-15 32z" fill="#6438b8"/><path d="M36 1l6 5-5 6zM64 1l-6 5 5 6z" fill="#ff9ac0"/><circle cx="42.5" cy="19" r="6.5" fill="#fff"/><circle cx="57.5" cy="19" r="6.5" fill="#fff"/><circle cx="44" cy="21" r="3.2" fill="#160f2b"/><circle cx="56" cy="21" r="3.2" fill="#160f2b"/><path d="M40 30h20c-2 10-18 10-20 0z" fill="#160f2b"/><path d="M42.5 30h5.5l-2.7 5.5zM52 30h5.5l-2.7 5.5z" fill="#fff"/><path d="M38 47v8M44 48v8M56 48v8M62 47v8" stroke="#ffb03a" stroke-width="4.5" stroke-linecap="round"/>`,
  },
} satisfies Record<string, Art>;
