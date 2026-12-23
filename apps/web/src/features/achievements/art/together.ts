import { cube, floor } from "./kit";
import type { Art } from "./kit";

/** Жуки сверху, головой вверх, 34×36, ноль — середина тела: [transform, светлый, тёмный бок, отличия]. */
const beetles = (
  ...list: readonly (readonly [string, string, string, string])[]
) =>
  `<g fill="none" stroke="#2a1636" stroke-width="3" stroke-linecap="round">${list
    .map(
      ([t, a, b, x]) =>
        `<g transform="${t}"><path d="M-8-4l-7-5M-9 3h-8M-8 9l-6 6M8-4l7-5M9 3h8M8 9l6 6"/><circle cy="-10" r="3.500" stroke-width="7"/><g stroke="none"><ellipse cy="3" rx="10.500" ry="12.500" fill="${a}"/><path d="M0-9.500a10.500 12.500 0 0 1 0 25z" fill="${b}"/></g><path d="M0-9v24" stroke-width="2"/>${x}</g>`,
    )
    .join("")}</g>`;

export const together = {
  critic: {
    bg: [
      "#c9741a",
      "#ffd98a",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".16"/>' +
        floor("#6b2f1e", "#8a4430"),
    ],
    o: `<path d="M24-6h52v42H24z" fill="#fff"/><path d="M50-6h26v42H50z" fill="#e3e8fb"/>${[34, 50, 66].map((x, i) => `<path transform="translate(${x} 6) scale(.85)" d="M0-9l2.600 5.800 6.400.7-4.800 4.200 1.400 6.300L0 4.800-5.600 8l1.400-6.300L-9-2.500l6.400-.7z" fill="${i < 2 ? "#ffb52e" : "#c3cbe8"}"/>`).join("")}<path d="M32 19h36M32 27h22" stroke="#8a98d0" stroke-width="3.500" stroke-linecap="round"/><path d="M14 38L4 22" stroke="#dfe6ff" stroke-width="5" stroke-linecap="round"/><circle cx="4" cy="21" r="5.500" fill="#ff5a6e"/><rect x="0" y="33" width="100" height="11" rx="5" fill="#26315f"/><path d="M8 36h24" stroke="#6f80c8" stroke-width="3" stroke-linecap="round"/><path d="M18 41h64l8 21 8 28c1 4-1 6-5 6H7c-4 0-6-2-5-6l8-28z" fill="#2fb8ae"/><path d="M50 41h32l8 21 8 28c1 4-1 6-5 6H50z" fill="#1c8088"/><path d="M16 56h68l8 34H8z" fill="#0f4a56"/>${["#ffd166", "#3cc2ff", "#ff5a6e", "#3ddc97"].map((c, i) => `<circle cx="${23 + 18 * i}" cy="68" r="7.500" fill="#082c36"/><circle cx="${23 + 18 * i}" cy="66" r="7.500" fill="${c}"/>`).join("")}<rect x="26" y="79" width="48" height="7" rx="3.500" fill="#dfe6ff"/>`,
  },
  guestbook: {
    bg: [
      "#12406e",
      "#4ab0e0",
      '<path d="M0 60h160v5H0zM0 100h160v5H0z" fill="#fff" opacity=".1"/>' +
        floor("#6b3518", "#8a4a26"),
    ],
    o: `<path d="M34 8V-9h10V8z" fill="#ffd166"/><path d="M54 8V-7h10V8z" fill="#3ddc97"/><path d="M84 20h20l-5 6 5 6H84zM84 56h20l-5 6 5 6H84z" fill="#ff8a3d"/><path d="M84 38h16l-5 6 5 6H84z" fill="#3cc2ff"/><rect x="24" y="10" width="68" height="87" rx="4" fill="#5e1230"/><path d="M20 6h66v86H24z" fill="#fff4e0"/><path d="M82 12v78M26 88h60" stroke="#d9bf98" stroke-width="2.500"/><rect x="14" y="0" width="64" height="84" rx="5" fill="#e03a5a"/><path d="M46 0h27a5 5 0 0 1 5 5v74a5 5 0 0 1-5 5H46z" fill="#b8264c"/><path d="M14 5a5 5 0 0 1 5-5h6v84h-6a5 5 0 0 1-5-5z" fill="#8a1a3c"/><path d="M78 16V5a5 5 0 0 0-5-5H62zM78 68v11a5 5 0 0 1-5 5H62z" fill="#ffd166"/><path d="M36 26h32a5 5 0 0 1 5 5v18a5 5 0 0 1-5 5H52l-9 10V54h-7a5 5 0 0 1-5-5V31a5 5 0 0 1 5-5z" fill="#fff"/><path transform="translate(52 41) scale(1.250)" d="M0-9l2.600 5.800 6.400.7-4.800 4.200 1.400 6.300L0 4.800-5.600 8l1.400-6.300L-9-2.500l6.400-.7z" fill="#ffb52e"/><g fill="none" stroke="#dfe6ff" stroke-width="3.500"><ellipse cx="13" cy="15" rx="7" ry="4"/><ellipse cx="3" cy="22" rx="3.800" ry="7" transform="rotate(28 3 22)"/><ellipse cx="-1" cy="46" rx="3.800" ry="7"/><ellipse cx="0" cy="70" rx="3.800" ry="7"/></g><path d="M0 29l-1 10M-1 53l1 10M0 77l2 14" stroke="#aab6e6" stroke-width="4.500" stroke-linecap="round"/><path d="M-7 90h17v7H-7z" fill="#aab6e6"/>`,
  },
  "bug-jar": {
    bg: [
      "#2f7a4a",
      "#b8e08a",
      '<circle cx="80" cy="80" r="50" fill="#fff" opacity=".18"/>' +
        floor("#6b4426", "#84562f"),
    ],
    o: `<rect x="16" y="24" width="68" height="70" rx="16" fill="#e8fbff" opacity=".4"/><path d="M18 78c10-5 54-5 64 0v2c0 8-6 14-14 14H32c-8 0-14-6-14-14z" fill="#4f9a4a"/><path d="M30 80l-4-14M36 80l2-11M70 80l5-14" stroke="#3a7a38" stroke-width="3" stroke-linecap="round"/><g stroke="#2a1636" stroke-width="3" stroke-linecap="round" fill="none"><path d="M36 54l-9-4M35 62H25M37 70l-8 6M64 54l9-4M65 62h10M63 70l8 6M44 38l-5-8M56 38l5-8"/></g><ellipse cx="50" cy="62" rx="17" ry="19" fill="#ff5a6e"/><path d="M50 43c10 0 17 8 17 19s-7 19-17 19z" fill="#d13b58"/><path d="M50 44v37" stroke="#2a1636" stroke-width="2.500"/><circle cx="41" cy="60" r="3.500" fill="#2a1636"/><circle cx="59" cy="60" r="3.500" fill="#2a1636"/><circle cx="43" cy="71" r="3" fill="#2a1636"/><circle cx="57" cy="71" r="3" fill="#2a1636"/><circle cx="50" cy="43" r="10" fill="#2a1636"/><circle cx="46" cy="42" r="3.600" fill="#fff"/><circle cx="54" cy="42" r="3.600" fill="#fff"/><circle cx="46.500" cy="43" r="1.600" fill="#2a1636"/><circle cx="53.500" cy="43" r="1.600" fill="#2a1636"/><rect x="16" y="24" width="68" height="70" rx="16" fill="none" stroke="#fff" stroke-width="4"/><path d="M25 38v32" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".8"/><rect x="18" y="10" width="64" height="16" rx="5" fill="#ffb05a"/><path d="M50 10h27a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H50z" fill="#d9813a"/><g fill="#6b3518"><circle cx="34" cy="18" r="2.200"/><circle cx="50" cy="18" r="2.200"/><circle cx="66" cy="18" r="2.200"/></g>`,
  },
  entomologist: {
    bg: [
      "#4a3fb8",
      "#b7a4ff",
      '<path d="M34 0v176M68 0v176M102 0v176M136 0v176" stroke="#fff" stroke-width="12" opacity=".12"/>',
    ],
    o: `<path d="M22 14L46-8l24 22" stroke="#ffe0a0" stroke-width="3.500" fill="none"/><circle cx="46" cy="-8" r="5" fill="#ffd166"/><rect x="-1" y="10" width="94" height="86" rx="5" fill="#b8682c"/><path d="M46 10h42a5 5 0 0 1 5 5v76a5 5 0 0 1-5 5H46z" fill="#8f4a1c"/><path d="M8 19h76v68H8z" fill="#fff3da"/><path d="M46 19h38v68H46z" fill="#f2dcb4"/>${beetles(
      [
        "translate(27 39) scale(.9)",
        "#3ddc97",
        "#1fa870",
        '<path d="M-4-14c-8-4-5-10-1-9M4-14c8-4 5-10 1-9"/>',
      ],
      [
        "translate(27 71) scale(.9)",
        "#ffb52e",
        "#e08a14",
        '<path d="M-7-1H7M-7 9H7"/>',
      ],
      [
        "translate(64 71) scale(.9)",
        "#3cc2ff",
        "#2a7ae0",
        '<path d="M-5 10h0M5 10h0" stroke="#fff" stroke-width="5"/>',
      ],
    )}<path d="M27 40h0M27 72h0M64 72h0" stroke="#fff" stroke-width="8" stroke-linecap="round"/><path d="M27 40h0M27 72h0M64 72h0" stroke="#ff5a6e" stroke-width="5.500" stroke-linecap="round"/><ellipse cx="56" cy="44" rx="9" ry="12" fill="none" stroke="#c09a60" stroke-width="2.500" stroke-dasharray="4 3"/><path d="M50 87l34-34v11L61 87zM67 87l17-17v5L72 87z" fill="#fff" opacity=".35"/>${beetles(["translate(83 26) rotate(38) scale(1.2)", "#ff5a6e", "#c93350", '<path d="M-3.500-12h0M3.500-12h0" stroke="#fff" stroke-width="7"/><path d="M-3-13h0M4-13h0" stroke-width="3.500"/>'])}`,
  },
  patron: {
    bg: [
      "#1a8a72",
      "#a8f0b8",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".16"/>' +
        floor("#4a1838", "#6e2450"),
    ],
    o: `<path d="M90 62c12-2 14-14 6-15-6 0-6 9 2 9 5 0 8-3 9-6" stroke="#d8557f" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M40 78h14v14H40zM62 78h14v14H62z" fill="#a83663"/><ellipse cx="60" cy="63" rx="35" ry="25" fill="#ff9dbb"/><path d="M60 38c19 0 35 11 35 25S79 88 60 88z" fill="#ee7a9f"/><path d="M27 76h16v16H27z" fill="#ff9dbb"/><path d="M75 74h16v18H75z" fill="#ee7a9f"/><path d="M27 90h16v7H27zM75 90h16v7H75zM43 88h11v6H43zM62 88h13v6H62z" fill="#d8557f"/><circle cx="74" cy="23" r="14" fill="#ffd166"/><path d="M74 9a14 14 0 0 1 0 28z" fill="#f0a93a"/><path d="M74 16v13" stroke="#a8660e" stroke-width="5" stroke-linecap="round"/><path d="M64 40c7 0 13 1.500 19 4.500l-2.500 4.500c-5-2.500-10-3.500-16.500-3.500z" fill="#8a2a50"/><path d="M14 47L8 29l17 7zM47 47l12-15-19 3z" fill="#e0628c"/><circle cx="32" cy="57" r="24" fill="#ffb3ca"/><path d="M32 33a24 24 0 0 1 0 48z" fill="#ff9dbb"/><circle cx="20" cy="51" r="5.500" fill="#fff"/><circle cx="43" cy="51" r="5.500" fill="#fff"/><circle cx="21" cy="52" r="3" fill="#160f2b"/><circle cx="44" cy="52" r="3" fill="#160f2b"/><ellipse cx="30" cy="63" rx="12" ry="8.500" fill="#ee7a9f"/><ellipse cx="26" cy="63" rx="2.500" ry="4" fill="#8a2a50"/><ellipse cx="34.500" cy="63" rx="2.500" ry="4" fill="#8a2a50"/><path d="M32 83L17 74v18zM32 83l15-9v18z" fill="#3a6bff"/><circle cx="32" cy="83" r="5" fill="#1c3fc0"/><g transform="rotate(-7 32 36)"><path d="M17-2h32l-3 36H20z" fill="#33295e"/><path d="M34-2h15l-3 36H34z" fill="#1c1540"/><path d="M19 20h28l-1 10H20z" fill="#ff5a6e"/><path d="M34 20h13l-1 10H34z" fill="#d13b58"/><rect x="7" y="30" width="52" height="8" rx="4" fill="#33295e"/><path d="M34 30h21a4 4 0 0 1 0 8H34z" fill="#1c1540"/><path d="M24 4l1 11" stroke="#8a7ad0" stroke-width="4" stroke-linecap="round"/></g>`,
  },
  "season-ticket": {
    bg: [
      "#8f1670",
      "#ff8ab8",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".14"/>',
    ],
    o: `<path d="M58 88l7-3 2 7-7 2zM46 98l5-4 4 6-6 3zM70 2l6 3-3 6-6-3z" fill="#fff0c0"/><g transform="translate(-1 6) rotate(-12 34 50)"><path d="M-4 18h64l-5 8 6 8-6 8 6 8-6 8 6 8-6 8 5 8H-4V62a12 12 0 0 0 0-24z" fill="#ffd166"/><path d="M-4 62v20h64l-5-8 6-8-3.500-4.500H7A12 12 0 0 1-4 62z" fill="#f0a93a"/><path d="M14 27h34v46H14z" fill="#fff0c0" stroke="#b5680e" stroke-width="3.500" stroke-linejoin="round"/>${cube("translate(31 51) scale(.82 .9)")}</g><g transform="translate(-6 5) rotate(13 88 50)"><path d="M73 18h30v20a12 12 0 0 0 0 24v20H74l5-8-6-8 6-8-6-8 6-8-6-8 6-8z" fill="#fff0c0"/><path d="M76 62h27v20H74l5-8-6-8z" fill="#f2cf80"/><path d="M85 28v44" stroke="#7a3a10" stroke-width="5" stroke-dasharray="8 4"/></g>`,
  },
  regular: {
    bg: [
      "#5a2418",
      "#b5602a",
      '<path d="M0 62h160v6H0z" fill="#3a130c"/><path d="M20 44h10v18H20zM23 34h4v12h-4z" fill="#3ddc97"/><path d="M130 44h10v18h-10zM133 34h4v12h-4z" fill="#ff7ab0"/><path d="M116 48h9v14h-9z" fill="#ffd166"/><path d="M0 108h160v68H0z" fill="#6b2a14"/><path d="M0 106h160v12H0z" fill="#e8924a"/>',
    ],
    o: `<path d="M8 50L-4 62l8 12" stroke="#2f72e0" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M40-4l37 18.500L40 33 3 14.500z" fill="#7ddcff"/><path d="M3 14.500L40 33v38H29L3 56z" fill="#3a8bff"/><path d="M77 14.500L40 33v38h11l26-15z" fill="#5535e6"/><path d="M14 26c2-5 8-6 12-1M51 23c3-7 9-10 14-7" stroke="#160f2b" stroke-width="4" stroke-linecap="round" fill="none"/><ellipse cx="22" cy="36" rx="5.500" ry="7" fill="#fff"/><ellipse cx="57" cy="34" rx="5.500" ry="7" fill="#fff"/><circle cx="24" cy="37" r="3.200" fill="#160f2b"/><circle cx="59" cy="35" r="3.200" fill="#160f2b"/><path d="M31 45c5 7 13 7 18-1z" fill="#fff" stroke="#160f2b" stroke-width="3" stroke-linejoin="round"/><path d="M40 63L25 54v17zM40 63l15-9v17z" fill="#ff5a6e"/><circle cx="40" cy="63" r="5" fill="#c93350"/><circle cx="4" cy="75" r="7" fill="#5aa8ff"/><path d="M94 46c18-3 18 24 0 22" fill="none" stroke="#c4ecff" stroke-width="6"/><path d="M62 34h34v42a4 4 0 0 1-4 4H66a4 4 0 0 1-4-4z" fill="#effbff"/><path d="M79 34h17v42a4 4 0 0 1-4 4H79z" fill="#b5dcf2"/><path d="M62 34h34v6H62z" fill="#7fb4d6"/><path d="M58 54c4-8 14-6 18-8 8-2 14 2 14 9 0 6 2 10 0 17l-9-5-6 8-7-8-9 3c1-6-3-10-1-16z" fill="#ffd166"/><path d="M76 46c8-2 14 2 14 9 0 6 2 10 0 17l-9-5-6 8z" fill="#e8a02e"/><path d="M58 60l16-3" stroke="#8a7aff" stroke-width="7" stroke-linecap="round"/><circle cx="75" cy="56" r="7.500" fill="#5aa8ff"/>`,
  },
} satisfies Record<string, Art>;
