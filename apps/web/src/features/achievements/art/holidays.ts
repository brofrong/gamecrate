import { cube, floor, pad, stars } from "./kit";
import type { Art } from "./kit";

export const holidays = {
  "true-love": {
    bg: [
      "#ff5a8a",
      "#ffb3a0",
      '<g fill="#fff" opacity=".35"><path d="M34 66c4-7 12-1 6 6l-6 6-6-6c-6-7 2-13 6-6zM126 54c3-6 10-1 5 5l-5 5-5-5c-5-6 2-11 5-5zM118 118c3-6 10-1 5 5l-5 5-5-5c-5-6 2-11 5-5z"/></g>',
    ],
    o: `<path d="M24 74C22 58 50 66 50 50 26 38 18 26 26 14c7-9 20-6 24 7 4-13 17-16 24-7 8 12 0 24-24 36 0 16 28 8 26 24" fill="none" stroke="#7a1240" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity=".35" transform="translate(2 3)"/><path d="M24 74C22 58 50 66 50 50 26 38 18 26 26 14c7-9 20-6 24 7 4-13 17-16 24-7 8 12 0 24-24 36 0 16 28 8 26 24" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>${pad("translate(2 68) rotate(-6) scale(.56)", "#3cc2ff", "#2a8fe0")}${pad("translate(53 64) rotate(6) scale(.56)", "#ffd166", "#e8a93a")}`,
  },
  chimes: {
    bg: [
      "#0d1450",
      "#4a55c8",
      '<g stroke-width="3" stroke-linecap="round" fill="none"><path d="M34 50v-9M34 62v9M28 56h-9M40 56h9M30 52l-5-5M38 60l5 5M38 52l5-5M30 60l-5 5" stroke="#ffd166"/><path d="M128 66v-8M128 78v8M122 72h-7M134 72h7M124 68l-5-5M132 76l5 5M132 68l5-5M124 76l-5 5" stroke="#ff7ab0"/></g><g fill="#fff"><circle cx="30" cy="96" r="2.200"/><circle cx="134" cy="102" r="2.200"/><circle cx="54" cy="40" r="2"/><circle cx="108" cy="44" r="2"/></g><path d="M0 132c30-12 60-4 84-6s50-6 76 4v46H0z" fill="#e6edff"/>',
    ],
    o: `<path d="M12 30l7-18 7 18zM74 30l7-18 7 18z" fill="#2f9a6a"/><path d="M50-2l24 30H26z" fill="#3dbb82"/><path d="M50-2l24 30H50z" fill="#24845a"/><path transform="translate(50 -6)" d="M0-9l2.600 5.800 6.400.7-4.800 4.200 1.400 6.300L0 4.800-5.600 8l1.400-6.300L-9-2.500l6.400-.7z" fill="#ffd166"/><path d="M14 34h72v62H14z" fill="#d8504a"/><path d="M50 34h36v62H50z" fill="#ac3438"/><path d="M14 34h7v62h-7z" fill="#fff0e0"/><path d="M79 34h7v62h-7z" fill="#dcc3bf"/><rect x="8" y="25" width="84" height="10" rx="5" fill="#fff"/><path d="M50 25h37a5 5 0 0 1 0 10H50z" fill="#cfd9f7"/><circle cx="50" cy="65" r="30" fill="#ffd166"/><path d="M50 35a30 30 0 0 1 0 60z" fill="#e0a02e"/><circle cx="50" cy="65" r="25.500" fill="#151b46"/><circle cx="51" cy="47.500" r="6.500" fill="#ffd166"/><circle cx="67" cy="65" r="7" fill="#ff5a6e"/><circle cx="50" cy="82" r="7" fill="#3ddc97"/><circle cx="33" cy="65" r="7" fill="#3cc2ff"/><path d="M50 65v-6" stroke="#9fb4ff" stroke-width="5" stroke-linecap="round"/><path d="M50 65l-11-18" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="50" cy="65" r="4" fill="#ffd166"/><path d="M4 98c8-10 20-4 24-4s14 6 22 2 16-4 24-2 14-4 22 4z" fill="#fff"/>`,
  },
  olivier: {
    bg: [
      "#8f1634",
      "#ff7a4d",
      '<path d="M20 52c20 18 40 14 60 0 20 14 40 18 60 0" fill="none" stroke="#5e0c26" stroke-width="3"/><g><circle cx="32" cy="62" r="5" fill="#ffd166"/><circle cx="52" cy="64" r="5" fill="#3cc2ff"/><circle cx="108" cy="64" r="5" fill="#3ddc97"/><circle cx="128" cy="62" r="5" fill="#ffd166"/></g>' +
        floor("#f3f4ff", "#ffffff"),
    ],
    o: `<path d="M64 38L90-2" stroke="#c3cbf0" stroke-width="7" stroke-linecap="round"/><path d="M66 32L88-2" stroke="#fff" stroke-width="2.500" stroke-linecap="round"/><path d="M8 58c0-20 18-32 42-32s42 12 42 32z" fill="#ffedb8"/><path d="M50 26c24 0 42 12 42 32H50z" fill="#f2d48c"/><g fill="#ff8a3d"><path d="M14 46l7-4 4 7-7 4zM60 48l8-2 2 8-8 2zM40 26l7-3 3 7-7 3z"/></g><g fill="#ff9fae"><path d="M34 48l7 3-3 7-7-3zM80 44l6 5-5 6-6-5z"/></g><g fill="#58b94a"><circle cx="28" cy="51" r="4.500"/><circle cx="74" cy="53" r="4.500"/><circle cx="36" cy="33" r="4"/><circle cx="64" cy="31" r="4"/><circle cx="50" cy="54" r="4"/></g>${[
      ["Y", 50, 16, "#ffd166", "#d99a20", "#7a4a00"],
      ["X", 27, 30, "#3cc2ff", "#1f86cc", "#fff"],
      ["B", 73, 34, "#ff5a6e", "#c22f4c", "#fff"],
      ["A", 50, 42, "#3ddc97", "#1f9e6a", "#fff"],
    ]
      .map(
        ([l, x, y, a, b, c]) =>
          `<g transform="translate(${x} ${y})"><circle cy="3" r="11" fill="${b}"/><circle r="11" fill="${a}"/><text y="5" text-anchor="middle" font-size="14" font-weight="800" fill="${c}" font-family="Inter,sans-serif">${l}</text></g>`,
      )
      .join(
        "",
      )}<path d="M4 56h92c0 22-16 36-32 38H36C20 92 4 78 4 56z" fill="#5b8af0"/><path d="M50 56h46c0 22-16 36-32 38H50z" fill="#3a5fd0"/><rect x="1" y="53" width="98" height="8" rx="4" fill="#dfe9ff"/><path d="M50 53h45a4 4 0 0 1 0 8H50z" fill="#b3c5f5"/><path d="M12 70l8 7 8-7 8 7 8-7 6 7 6-7 8 7 8-7 8 7 8-7" fill="none" stroke="#fff" stroke-width="3.500" stroke-linejoin="round" stroke-linecap="round"/>`,
  },
  holidays: {
    bg: [
      "#2f8fe8",
      "#c4ecff",
      '<path d="M20 66c0-8 10-9 12-3 8-2 11 8 3 9H24c-5 0-6-4-4-6zM116 58c0-8 10-9 12-3 8-2 11 8 3 9h-11c-5 0-6-4-4-6z" fill="#fff" opacity=".8"/><path d="M0 88c40 6 60 40 100 56 24 8 40 8 60 8v28H0z" fill="#fff"/><path d="M0 108c30 8 56 38 96 50 24 6 40 6 64 6v16H0z" fill="#cfe0fb"/><path d="M122 124l10-24 12 24z" fill="#2f9a7a"/>',
    ],
    o: `<g fill="#fff"><circle cx="2" cy="68" r="6"/><circle cx="-6" cy="58" r="4"/><circle cx="13" cy="81" r="5"/></g><g transform="translate(2 5) rotate(18 50 50)"><path d="M26 66v14M70 66v14" stroke="#7a3f1e" stroke-width="6"/><path d="M4 82h78c16 0 20-14 11-22" fill="none" stroke="#a85a2a" stroke-width="7" stroke-linecap="round"/>${pad("translate(6 22) scale(1.060 1.050)", "#7a6cff", "#5038d8")}<path d="M34 24C22 14 14 28 2 18" fill="none" stroke="#ff5a6e" stroke-width="7" stroke-linecap="round"/>${cube("translate(48 13) scale(1.050)", "#fff0b8", "#ffc23d", "#e08a1e")}<path d="M29 17l19 9.500L67 17v6l-19 9.500L29 23z" fill="#ff5a6e"/><path d="M48 26.500L67 17v6l-19 9.500z" fill="#c93350"/><ellipse cx="40" cy="13" rx="3" ry="4" fill="#2a1636"/><ellipse cx="57" cy="13" rx="3" ry="4" fill="#2a1636"/></g>`,
  },
  socks: {
    bg: [
      "#f0a04a",
      "#ffe6a8",
      '<circle cx="118" cy="50" r="12" fill="#fff" opacity=".55"/><path d="M0 116c30-16 60-10 84-2s50 2 76-8v70H0z" fill="#d98a3a"/>' +
        floor("#b56a2a", "#cc8038"),
    ],
    o: `<rect x="0" y="66" width="96" height="30" rx="15" fill="#3b4a9a"/><path d="M50 66h31a15 15 0 0 1 0 30H50z" fill="#28357a"/>${[16, 37, 59, 80].map((x, i) => `<circle cx="${x}" cy="81" r="10" fill="${i % 2 ? "#ffd166" : "#7ddcff"}"/><path d="M${x + 6} 81a6 6 0 1 1-6-6 4 4 0 0 1 1 8" fill="none" stroke="#26315f" stroke-width="2.500" stroke-linecap="round"/>`).join("")}<path d="M6 47h70c18 0 18 23 0 23H6z" fill="#fff4e0"/><path d="M18 47h8v23h-8zM34 47h8v23h-8zM50 47h8v23h-8z" fill="#ff5a6e"/><path d="M74 47h2c18 0 18 23 0 23h-2c5-7 5-16 0-23z" fill="#ff5a6e"/><path d="M6 60h83c-1 6-5 10-13 10H6z" fill="#7a1240" opacity=".22"/><rect x="0" y="44" width="11" height="28" rx="5" fill="#ff8a9a"/><path d="M22 6h34v13h42c11 0 11 17 0 17H64c-2 8-6 12-14 12H36C22 48 22 36 22 28z" fill="#6fb04a"/><path d="M39 6h17v13h42c11 0 11 17 0 17H64c-2 8-6 12-14 12H39z" fill="#4f8f38"/><path d="M93 19h5c11 0 11 17 0 17h-5c4-5 4-12 0-17z" fill="#ffd166"/><path d="M22 27c11 0 19 8 19 21h-5C22 48 22 36 22 27z" fill="#ffd166"/><rect x="17" y="-4" width="42" height="14" rx="5" fill="#ffe9a8"/><path d="M38-4h16a5 5 0 0 1 5 5v4a5 5 0 0 1-5 5H38z" fill="#f0c050"/><path d="M26 0v6M34 0v6M42 0v6M50 0v6" stroke="#b5832a" stroke-width="3" stroke-linecap="round"/>`,
  },
  tulip: {
    bg: [
      "#8f7af0",
      "#ffd0ea",
      '<path d="M40 30h80v98H40z" fill="#fff" opacity=".22"/><path d="M77 30h6v98h-6zM40 72h80v6H40z" fill="#fff" opacity=".35"/>' +
        floor("#e06aa0", "#f28cba"),
    ],
    o: `<path d="M46 38h8v52h-8z" fill="#2fa866"/><path d="M22 38h8v8h8v8h8v16h-8v-8h-8v-8h-8z" fill="#3ddc7f"/><path d="M78 32h-8v8h-8v8h-8v16h8v-8h8v-8h8z" fill="#23925a"/><path d="M26-2h8v8h8v28h8v8H34v-8h-8z" fill="#ff8ab8"/><path d="M74-2h-8v8h-8v28h-8v8h16v-8h8z" fill="#c9286c"/><path d="M42 4h4v-12h8V4h4v32H42z" fill="#f03a80"/><path d="M42 4h4v-12h4v44h-8z" fill="#ff5c9a"/><path d="M34 14h6v12h-6z" fill="#ffd0e2"/><path d="M28 64h44c0 5 6 5 6 12v12c0 5-3 8-8 8H30c-5 0-8-3-8-8V76c0-7 6-7 6-12z" fill="#e8fbff" opacity=".45"/><path d="M22 78h56v10c0 5-3 8-8 8H30c-5 0-8-3-8-8z" fill="#3cc2ff" opacity=".7"/><path d="M50 78h28v10c0 5-3 8-8 8H50z" fill="#1f7fd0" opacity=".5"/><path d="M28 64c0 5-6 5-6 12v12c0 5 3 8 8 8h40c5 0 8-3 8-8V76c0-7-6-7-6-12" fill="none" stroke="#fff" stroke-width="4"/><rect x="24" y="59" width="52" height="8" rx="4" fill="#fff"/><path d="M50 59h22a4 4 0 0 1 0 8H50z" fill="#cbd6ff"/><path d="M31 77v10" stroke="#fff" stroke-width="5" stroke-linecap="round"/>`,
  },
  "april-fool": {
    bg: [
      "#0c9aa8",
      "#9af0d0",
      '<g><path d="M28 66l8-4 3 7-8 4z" fill="#ffd166"/><path d="M122 52l8 4-3 7-8-4z" fill="#ff7ab0"/><path d="M26 98l7 4-4 6-7-4z" fill="#fff"/><path d="M130 86l8-2 2 7-8 2z" fill="#ffd166"/><path d="M46 38l7 3-3 7-7-3z" fill="#fff"/></g>' +
        floor("#0a6472", "#0f7f8c"),
    ],
    o: `<path d="M76 74l20-22 10 6-16 20z" fill="#5a2fc0"/><path d="M76 74l20-22 5 3-18 21z" fill="#a98cff"/><path d="M34 74l32-6-32-6 34-7-30-6 30-6" fill="none" stroke="#1c2a5e" stroke-width="5.500" stroke-linejoin="round" stroke-linecap="round"/><g transform="translate(6 -1) rotate(10 50 40) scale(.9)"><rect x="30" y="36" width="42" height="12" rx="4" fill="#fff"/><path d="M52 36h16a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H52z" fill="#cbd6ff"/><path d="M30 36C24 14 26-10 54-10s30 24 20 46z" fill="#ff4a5e"/><path d="M52-10c30-1 32 24 22 46H52z" fill="#cc2745"/><path d="M34 32C16 32 12 8 24 4c10-3 14 8 14 18" fill="#ff7484" stroke="#a81838" stroke-width="3" stroke-linecap="round"/><path d="M40 0c3-3 7-4 11-4" stroke="#ffc0c8" stroke-width="5" stroke-linecap="round" fill="none"/></g><path d="M20 74h60v24H20z" fill="#7a4be8"/><path d="M50 74h30v24H50z" fill="#5a2fc0"/><rect x="15" y="71" width="70" height="8" rx="3" fill="#a98cff"/><path d="M50 71h32a3 3 0 0 1 3 3v2a3 3 0 0 1-3 3H50z" fill="#7f5cf0"/><circle cx="32" cy="88" r="4.500" fill="#ffd166"/><circle cx="50" cy="88" r="4.500" fill="#ff7ab0"/><circle cx="68" cy="88" r="4.500" fill="#ffd166"/>`,
  },
  gagarin: {
    bg: [
      "#0a0f3d",
      "#2b3fb0",
      stars +
        '<circle cx="80" cy="190" r="80" fill="#3cc2ff"/><path d="M30 134c14-10 30-4 34 4s18 2 22 10-10 14-26 14-40-14-30-28zM104 128c12 0 26 8 28 18s-20 6-26-2-10-14-2-16z" fill="#54d08a"/>',
    ],
    o: `<path d="M26 82h48l8 14H18z" fill="#ff7a3d"/><path d="M50 82h24l8 14H50z" fill="#d85a24"/><rect x="24" y="76" width="52" height="10" rx="5" fill="#dfe6ff"/><circle cx="50" cy="44" r="38" fill="#f3f4ff"/><path d="M50 6a38 38 0 0 1 0 76z" fill="#c3cbf0"/><rect x="8" y="36" width="9" height="20" rx="4" fill="#ff5a6e"/><rect x="83" y="36" width="9" height="20" rx="4" fill="#c93350"/><path d="M46 6h8v12h-8z" fill="#ff5a6e"/><rect x="19" y="22" width="62" height="46" rx="22" fill="#26315f"/><rect x="23" y="26" width="54" height="38" rx="18" fill="#ff9f5a"/><circle cx="60" cy="40" r="8" fill="#ffe9a8"/><path d="M25 52h3v-0h8v-6h8v6h8v6h23.500c-3 4-8 6-13.500 6H41c-8 0-14-5-16-12z" fill="#7a3fd0"/><path d="M60 58v-5h6v5h9.500c-3 4-8 6-13.500 6h-2z" fill="#5535a8"/><path d="M29 44c0-8 5-13 12-14" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round" opacity=".9"/>`,
  },
  "may-4": {
    bg: [
      "#1c0628",
      "#a8246a",
      '<g stroke="#fff" stroke-width="2.500" stroke-linecap="round" opacity=".45"><path d="M32 62l8 6M56 36l4 7M24 96h10M134 104l-8-4M104 118l-6-6"/></g>',
    ],
    o: `<path d="M24 82c-12 16 4 22 18 14s22-14 32-6 6 18 20 18" fill="none" stroke="#123f8a" stroke-width="8" transform="translate(1 3)"/><path d="M24 82c-12 16 4 22 18 14s22-14 32-6 6 18 20 18" fill="none" stroke="#3a8bff" stroke-width="7.500"/><g transform="translate(-2 3) rotate(38 50 52) scale(.98 .92)"><rect x="36" y="-14" width="28" height="72" rx="14" fill="#3dffa0" opacity=".22"/><rect x="41" y="-9" width="18" height="66" rx="9" fill="#3dffa0"/><rect x="45.500" y="-4" width="9" height="60" rx="4.500" fill="#fff"/><path d="M46 6l8 5M46 20l8 5M46 34l8 5" stroke="#a8ffd6" stroke-width="3.500" stroke-linecap="round"/><path d="M64 58l9 2v14l-9 8z" fill="#8fa0d8"/><path d="M34 52h32v30H34z" fill="#eef3ff"/><path d="M50 52h16v30H50z" fill="#c3cff2"/><path d="M38 52h4v14h-4zM45 52h4v14h-4zM52 52h4v14h-4zM59 52h4v14h-4z" fill="#e8a92e"/><path d="M40 82h20l-4 14H44z" fill="#3a8bff"/><path d="M50 82h10l-4 14h-6z" fill="#2563c8"/><path d="M42 88h16" stroke="#174a9a" stroke-width="3"/></g>`,
  },
  "inner-child": {
    bg: [
      "#ffd98f",
      "#ff8f7a",
      '<g fill="#fff" opacity=".22"><path d="M24 0h14v176H24zM58 0h14v176H58zM92 0h14v176H92zM126 0h14v176h-14z"/></g>' +
        floor("#b5485a", "#cc5f6c"),
    ],
    o: `<path d="M14 52C-4 50 2 66-3 78c10 2 18-6 20-14" fill="#e8482e"/><path d="M66 60l10 26M34 60l-4 28" stroke="#b9c4ee" stroke-width="8" stroke-linecap="round"/><path d="M24 60l-8 26M58 62l2 28" stroke="#fff" stroke-width="8" stroke-linecap="round"/><path d="M12 56c0-14 14-14 24-13 14 1 16-15 18-29l22 6c0 28-2 48-22 48H30c-12 0-18-4-18-12z" fill="#fff"/><path d="M48 41c4-6 5-17 6-27l22 6c0 28-2 48-22 48h-6z" fill="#d5ddfa"/><path d="M56 4c-12 1-17 8-12 14-8 3-8 11-2 14-6 3-6 10-2 14 16 0 21-16 22-32z" fill="#e8482e"/><path d="M22 41h22v15c0 6-22 6-22 0z" fill="#ffc23d"/><path d="M33 41h11v15c0 3-5 5-11 5z" fill="#e8952a"/><g transform="translate(56 -4) rotate(38) scale(.72)"><path d="M12 14L6-10l20 18zM28 10l2-22 16 20z" fill="#4a56e0"/>${pad("", "#7d8cff", "#4a56e0")}</g><path d="M-2 82c26 22 78 22 104 0" fill="none" stroke="#7a3f9a" stroke-width="8" stroke-linecap="round"/>`,
  },
  solstice: {
    bg: [
      "#5ab8ff",
      "#ffe08a",
      '<path d="M80 0h80v176H80z" fill="#1d1f66"/><g fill="#fff"><circle cx="92" cy="34" r="2"/><circle cx="136" cy="64" r="2.200"/><circle cx="132" cy="112" r="2.200"/></g><path d="M22 58c0-8 10-9 12-3 8-2 10 8 3 9H26c-5 0-6-4-4-6z" fill="#fff"/><path d="M0 128h80v48H0z" fill="#6cc45a"/><path d="M80 128h80v48H80z" fill="#2a4a5e"/>',
    ],
    o: `<path d="M36 68l-9 28M64 68l9 28" stroke="#c9742e" stroke-width="8" stroke-linecap="round"/><path d="M50 68v24M33 82h34" stroke="#8a4a22" stroke-width="6" stroke-linecap="round"/><rect x="20" y="61" width="60" height="11" rx="5" fill="#f0a050"/><path d="M50 61h25a5 5 0 0 1 0 11H50z" fill="#b5652e"/><g transform="translate(25 33) scale(1.120)"><path d="M0-30l6 9 10-5 1 11 11 1-5 10 7 6-7 7 3 10-11 0-4 9-10-5-8 5-4-9-11 0 3-10-9-6 8-7-5-10 11-1 1-11 9 5z" fill="#ff8a2e"/><circle r="20" fill="#ffd84a"/><path d="M0-20a20 20 0 0 1 0 40z" fill="#ffbe2e"/></g><path d="M84-2C56-4 44 18 48 38s24 30 46 18c-16-2-24-14-24-30S76 4 84-2z" fill="#eef2ff"/><path d="M48 38c4 20 24 30 46 18-16-2-24-14-24-30-8 8-14 14-22 12z" fill="#c3cdf5"/><g fill="#2a1636"><circle cx="24" cy="30" r="3.500"/><circle cx="38" cy="30" r="3.500"/><circle cx="54" cy="30" r="3.200"/><circle cx="64" cy="31" r="3.200"/></g><g fill="none" stroke="#2a1636" stroke-width="3" stroke-linecap="round"><path d="M18 21l9 4M42 24l-6 2M25 44c4-4 9-4 12-1M50 22l6 3M68 23l-7 3M55 43c3-3 7-3 9 0"/></g>`,
  },
  "gamer-day": {
    bg: [
      "#2a1470",
      "#9a5cf0",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#ffd166" opacity=".2"/>' +
        floor("#1d0d52", "#3a1f8a"),
    ],
    o: `<path d="M-3 78l-6 16h12zM103 78l-6 16h12z" fill="#ffd166"/><path d="M103 78v16h6z" fill="#e8a02e"/><path d="M-6 74C14 48 86 48 106 74 92 104 8 104-6 74z" fill="#f0405e"/><path d="M50 54.500c22 0 45 6.500 56 19.500-7 15-31 22.500-56 22.500z" fill="#b8234c"/><path d="M-4 75c26 10 82 10 108 0" fill="none" stroke="#ffd166" stroke-width="4" stroke-linecap="round"/><path d="M22 90c8 2 14 2.500 20 2.500" stroke="#ff9aaa" stroke-width="4" stroke-linecap="round" fill="none"/><circle cx="-3" cy="76" r="5" fill="#ffe39a"/><circle cx="103" cy="76" r="5" fill="#ffe39a"/><path d="M20 66c14 5 46 5 60 0" stroke="#7a1238" stroke-width="7" stroke-linecap="round" fill="none" opacity=".5"/>${pad("translate(12.500 17) scale(.92 .98)")}<path d="M27 25l-6-25 15 9L50-9l14 18L79 0l-6 25z" fill="#ffd166"/><path d="M50-9l14 18L79 0l-6 25H50z" fill="#e8a02e"/><path d="M27 19h46v8H27z" fill="#b56a10"/><circle cx="50" cy="12" r="4.500" fill="#ff5a6e"/><g fill="#fff0b8"><circle cx="21" cy="-1" r="4"/><circle cx="50" cy="-9" r="4"/><circle cx="79" cy="-1" r="4"/></g>`,
  },
  "september-1": {
    bg: [
      "#17483f",
      "#3f9a74",
      '<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" opacity=".4"><path d="M24 78h10M29 73v10M48 44l7 9M55 44l-7 9"/><path d="M120 116l9-15 9 15z"/></g><path d="M0 142h160v34H0z" fill="#c98a4a"/><path d="M0 142h160v5H0z" fill="#e8b272"/>',
    ],
    o: `<g transform="translate(-3 1) rotate(14 50 50)"><path d="M39-6c-3 4-3 9 0 13M61-6c3 4 3 9 0 13M4 76c-2 5-2 9 1 13M96 76c2 5 2 9-1 13" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M50 24V2" stroke="#dfe6ff" stroke-width="4"/><circle cx="50" cy="0" r="5" fill="#ff5a6e"/><rect x="43" y="14" width="14" height="28" rx="6" fill="#a85a2a"/><path d="M50 14h1a6 6 0 0 1 6 6v22h-7z" fill="#7a3f1e"/><circle cx="50" cy="88" r="9" fill="#a8660e"/><path d="M50 38c20 0 22 14 24 28 1 8 6 10 12 14v6H14v-6c6-4 11-6 12-14 2-14 4-28 24-28z" fill="#ffd166"/><path d="M50 38c20 0 22 14 24 28 1 8 6 10 12 14v6H50z" fill="#e8a02e"/><path d="M34 62c1-6 3-10 7-12" stroke="#fff4c8" stroke-width="5" stroke-linecap="round" fill="none"/><path d="M50 40L38 66l-8-2zM50 40l12 26 8-2z" fill="#d83a58"/><path d="M50 38C36 20 18 22 18 34s18 16 32 6z" fill="#ff6a80"/><path d="M50 38c14-18 32-16 32-4s-18 16-32 6z" fill="#e0405e"/><circle cx="50" cy="38" r="7" fill="#ff9aa8"/></g>`,
  },
  "day-256": {
    bg: [
      "#141f58",
      "#4a78e0",
      '<g stroke-width="4" stroke-linecap="round" opacity=".55"><path d="M24 58h12M126 58h10M22 116h10" stroke="#3ddc97"/><path d="M42 58h6M126 70h14M128 116h10" stroke="#ffd166"/><path d="M22 70h14" stroke="#7ddcff"/></g>' +
        floor("#0d1540", "#1d2a6a"),
    ],
    o: `<path d="M42 10C40-2 32-6 24-2M58 10c2-12 10-16 18-12" fill="none" stroke="#c97a4a" stroke-width="4" stroke-linecap="round"/><circle cx="24" cy="-2" r="4" fill="#ff9a3d"/><circle cx="76" cy="-2" r="4" fill="#ff9a3d"/><g fill="none" stroke="#6b3518" stroke-width="5.500" stroke-linecap="round" stroke-linejoin="round"><path d="M24 48L8 42 0 30M20 58L2 60-6 72M76 48l16-6 8-12M80 58l18 2 8 12"/></g><ellipse cx="50" cy="60" rx="33" ry="32" fill="#ff9a3d"/><path d="M50 28c18 0 33 14 33 32S68 92 50 92z" fill="#d96a1e"/><circle cx="50" cy="26" r="21" fill="#9a5230"/><path d="M50 5a21 21 0 0 1 0 42z" fill="#743c20"/><path d="M44 41c4 3 8 3 12 0" stroke="#ffd9a8" stroke-width="3" stroke-linecap="round" fill="none"/><circle cx="37" cy="25" r="12" fill="#fff" stroke="#ff5a8a" stroke-width="4"/><circle cx="63" cy="25" r="12" fill="#fff" stroke="#ff5a8a" stroke-width="4"/><circle cx="39" cy="29" r="4.500" fill="#160f2b"/><circle cx="61" cy="29" r="4.500" fill="#160f2b"/><path d="M24 56h52v36H24z" fill="#dfe6ff"/><path d="M50 56h26v36H50z" fill="#b3bfe8"/><path d="M40 66l-8 8 8 8M60 66l8 8-8 8M53 64l-6 20" fill="none" stroke="#3a4ab0" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><rect x="6" y="90" width="88" height="7" rx="3" fill="#8a98d0"/><path d="M21 68L8 76l6 13M79 68l13 8-6 13" fill="none" stroke="#6b3518" stroke-width="5.500" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  snowman: {
    bg: [
      "#2a56c8",
      "#a8dcff",
      '<g fill="#fff"><circle cx="46" cy="46" r="3"/><circle cx="112" cy="44" r="3"/><circle cx="28" cy="110" r="3"/><circle cx="134" cy="112" r="3"/><circle cx="42" cy="100" r="2.500"/><circle cx="120" cy="98" r="2.500"/></g><path d="M0 128c30-10 60-4 84-4s50-6 76 2v50H0z" fill="#fff"/><path d="M0 146c40-10 100-4 160-2v32H0z" fill="#d3e4fb"/>',
    ],
    o: `<path d="M36 46C24 66 2 66 6 50S-2 38 4 30M64 46c12 20 34 20 30 4s8-12 2-20" fill="none" stroke="#1c2a5e" stroke-width="4.500" stroke-linecap="round"/>${pad("translate(-12 18) rotate(-12) scale(.45)", "#ffd166", "#e89a2e")}${pad("translate(76 10) rotate(12) scale(.45)", "#ff7a8a", "#d83a58")}<circle cx="50" cy="74" r="25" fill="#fff"/><path d="M50 49a25 25 0 0 1 0 50z" fill="#c3d4f7"/><circle cx="50" cy="46" r="19" fill="#fff"/><path d="M50 27a19 19 0 0 1 0 38z" fill="#c3d4f7"/><circle cx="50" cy="20" r="16" fill="#fff"/><path d="M50 4a16 16 0 0 1 0 32z" fill="#d9e4fb"/><path d="M34 29c10 7 22 7 32 0l2 7c-11 8-25 8-36 0z" fill="#3ddc97"/><path d="M56 36l10-3 4 19-10 2z" fill="#22a878"/><path d="M34 10l4-20h24l4 20z" fill="#ff5a6e"/><path d="M50-10h12l4 20H50z" fill="#c93350"/><path d="M34 5h32l1 5H33z" fill="#8a1f3a"/><circle cx="43" cy="17" r="2.800" fill="#160f2b"/><circle cx="58" cy="17" r="2.800" fill="#160f2b"/><path d="M50 19l19 5-19 3z" fill="#ff8a2e"/><circle cx="50" cy="66" r="3.500" fill="#26315f"/><circle cx="50" cy="79" r="3.500" fill="#26315f"/><path d="M10 100c8-10 18-6 24-6s12 4 20 1 20-5 36 5z" fill="#fff"/>`,
  },
  pumpkin: {
    bg: [
      "#3b1457",
      "#c2415a",
      stars +
        '<circle cx="52" cy="54" r="20" fill="#ffd9a0"/><path d="M112 128V84c0-16 26-16 26 0v44zM18 130V98c0-12 20-12 20 0v32z" fill="#2a0f42"/><path d="M8 132c40-12 100-12 144 0v46H8z" fill="#1b0a2e"/>',
    ],
    o: `<path d="M46 32c0-10-2-14-8-18l9-5c6 6 8 12 8 22z" fill="#4f9a4a"/><ellipse cx="24" cy="61" rx="17" ry="26" fill="#e8701c"/><ellipse cx="76" cy="61" rx="17" ry="26" fill="#b94d10"/><ellipse cx="36" cy="61" rx="17" ry="30" fill="#ff8f2e"/><ellipse cx="64" cy="61" rx="17" ry="30" fill="#e06a1a"/><ellipse cx="50" cy="61" rx="15" ry="31" fill="#ff9f3f"/><path d="M27 56l9-13 9 13zM55 56l9-13 9 13zM46 65l4-7 4 7z" fill="#fff09a"/><path d="M24 67l9 4 3-3 6 5 5-3 3 3 3-3 5 3 6-5 3 3 9-4c-4 14-14 20-26 20s-22-6-26-20z" fill="#ffe36b"/>`,
  },
} satisfies Record<string, Art>;
