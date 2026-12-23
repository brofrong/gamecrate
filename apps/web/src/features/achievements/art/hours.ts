import { cube, floor, pad, stars } from "./kit";
import type { Art } from "./kit";

export const hours = {
  h10: {
    bg: ["#1b7fb8", "#8fe0f0", floor("#0f4c78", "#17659a")],
    o: `${pad("translate(38 2) scale(.52)", "#ffffff", "#dff3ff")}<path d="M88 44c6-6-2-10 2-18" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round" opacity=".8"/><path d="M24 58C-4 40-2 84 22 82" fill="none" stroke="#26315f" stroke-width="7" stroke-linecap="round"/><path d="M72 62l16-14 8 5-18 32z" fill="#c93350"/><path d="M20 62c0-20 60-20 60 0l4 24c0 6-4 8-10 8H26c-6 0-10-2-10-8z" fill="#ff5a6e"/><path d="M50 47c17 0 30 5 30 15l4 24c0 6-4 8-10 8H50z" fill="#d8405a"/><path d="M34 48c2-8 30-8 32 0z" fill="#26315f"/><circle cx="50" cy="39" r="5" fill="#ffd166"/><path d="M28 64c2-6 6-8 12-9" stroke="#ffb3bd" stroke-width="5" fill="none" stroke-linecap="round"/>`,
  },
  h50: {
    bg: [
      "#2c1a6b",
      "#7a3fd0",
      stars +
        '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#ffd166" opacity=".18"/>',
    ],
    o: `<circle cx="54" cy="54" r="42" fill="#a8660e"/><circle cx="49" cy="50" r="42" fill="#ffc83d"/><path d="M49 8a42 42 0 0 1 0 84z" fill="#f0a81e"/><circle cx="49" cy="50" r="33" fill="none" stroke="#a8660e" stroke-width="3" stroke-dasharray="1 7" stroke-linecap="round"/>${cube("translate(49 47) scale(1.15)", "#fff0b8", "#d98a12", "#a8660e")}<text x="49" y="82" text-anchor="middle" font-size="13" font-weight="800" fill="#8a5208" font-family="Inter,sans-serif">50</text><path d="M18 40c4-14 14-20 24-22" stroke="#fff3c4" stroke-width="5" fill="none" stroke-linecap="round"/>`,
  },
  h100: {
    bg: [
      "#ff6f9c",
      "#ffc2a8",
      '<g fill="#fff" opacity=".7"><circle cx="34" cy="66" r="3"/><circle cx="58" cy="34" r="3"/><circle cx="126" cy="60" r="3"/><circle cx="104" cy="34" r="2.5"/></g>' +
        floor("#b03a72", "#cb4c84"),
    ],
    o: `<ellipse cx="50" cy="90" rx="46" ry="7" fill="#f3f4ff"/><g stroke="#26315f" stroke-width="3">${[26, 38, 50, 62, 74].map((x, i) => `<path d="M${x} ${i % 4 ? 32 : 52}V${i % 4 ? 20 : 40}"/>`).join("")}</g>${[26, 38, 50, 62, 74].map((x, i) => `<circle cx="${x}" cy="${i % 4 ? 16 : 36}" r="6" fill="${["#3cc2ff", "#ffd166", "#ff3d5a", "#3ddc97", "#5b6cff"][i]}"/><circle cx="${x - 2}" cy="${i % 4 ? 14 : 34}" r="1.8" fill="#fff" opacity=".8"/>`).join("")}<path d="M30 34h40v24H30z" fill="#fff4e0"/><path d="M50 34h20v24H50z" fill="#ecd6bb"/><path d="M28 32h44v7c-3 6-7 6-8 0-2 8-9 8-10 0-2 5-7 5-8 0-2 8-9 8-10 0-1 5-6 5-8 0z" fill="#8a4bd8"/><path d="M14 56h72v32H14z" fill="#fff4e0"/><path d="M50 56h36v32H50z" fill="#ecd6bb"/><path d="M12 54h76v7c-3 7-8 7-10 0-2 9-10 9-12 0-2 6-8 6-10 0-2 9-10 9-12 0-2 6-8 6-10 0-2 9-10 9-12 0-2 5-8 5-10 0z" fill="#a85cf0"/><text x="50" y="84" text-anchor="middle" font-size="16" font-weight="800" fill="#7a2fc0" font-family="Inter,sans-serif">100</text>`,
  },
  h250: {
    bg: [
      "#0b2747",
      "#1a7a8c",
      [12, 106]
        .map(
          (x) =>
            `<g transform="translate(${x} 10)"><path d="M0 0h42v120H0z" fill="#1a2a5c"/><path d="M5 14h32v13H5zM5 32h32v13H5zM5 50h32v13H5zM5 68h32v13H5z" fill="#4a62ac"/><path d="M19 20.5h13M19 38.5h13M19 56.5h13M19 74.5h13" stroke="#101a3a" stroke-width="3"/><g fill="#3ddc97"><circle cx="12" cy="20.5" r="2.5"/><circle cx="12" cy="56.5" r="2.5"/></g><g fill="#ffd166"><circle cx="12" cy="38.5" r="2.5"/><circle cx="12" cy="74.5" r="2.5"/></g></g>`,
        )
        .join("") + floor("#0c3a52", "#2a9aa8"),
    ],
    o: `<path d="M10 70l18 22M28 70L10 92M72 70l18 22M90 70L72 92" stroke="#e8a35a" stroke-width="5" stroke-linecap="round"/><path d="M0 66h100v7H0z" fill="#ffc27a"/><path d="M50 66h50v7H50z" fill="#d98544"/><path d="M0 66c-6-14 8-18 20-16 14 0 18 8 16 16z" fill="#f3f4ff"/>${cube("translate(22 41) rotate(-14) scale(1.15)")}<path d="M8 40c2 3 6 4 8 1M25 42c2 3 6 2 7-1" stroke="#16205a" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M1 30C2 8 22 2 38 8c10 4 12 12 10 20-4-4-8-5-11-4L18 34z" fill="#ff5a6e"/><circle cx="48" cy="30" r="5.5" fill="#fff"/><path d="M27 69c-1-10 3-17 12-17 13 0 17-14 28-14 14 0 19 15 30 21 4 2 4 7 3 10z" fill="#ff8a4a"/><path d="M67 38c14 0 19 15 30 21 4 2 4 7 3 10H67z" fill="#d9602e"/><path d="M43 51.5v17M85 50v18" stroke="#ffe08a" stroke-width="4"/><path d="M50 60h26v22H50z" fill="#ff8a4a"/><path d="M64 60h12v22H64z" fill="#d9602e"/><path d="M63 38.5v43" stroke="#ffe08a" stroke-width="4"/><path d="M27 61h73M50 74h26" stroke="#8a2f3a" stroke-width="4"/><path d="M53 82v5M63 82v5M73 82v5" stroke="#ffe08a" stroke-width="4"/><path d="M58 22h12L58 34h12M76 2h16L76 18h16" stroke="#bff3ff" stroke-width="4" fill="none" stroke-linejoin="round" stroke-linecap="round"/>`,
  },
  h500: {
    bg: [
      "#0c7a58",
      "#8ee6a4",
      '<path d="M80 88L20 10h30zM80 88l60-78h-30zM80 88L0 120v-26zM80 88l80 32v-26z" fill="#fff" opacity=".12"/>',
    ],
    o: `<path d="M18-26h11l24 38h-9zM82-26H71L47 12h9z" fill="#ff5a6e"/><path d="M82-26H71L47 12h9z" fill="#c93350"/><g transform="rotate(5 50 14)"><path d="M43 6h14v18H43z" fill="#dfe6ff"/><path d="M50 6h7v18h-7z" fill="#8a93c4"/><rect x="14" y="20" width="72" height="80" rx="8" fill="#fff"/><path d="M50 20h28a8 8 0 0 1 8 8v64a8 8 0 0 1-8 8H50z" fill="#dfe3fa"/><path d="M14 36v-8a8 8 0 0 1 8-8h56a8 8 0 0 1 8 8v8z" fill="#5535e6"/><path d="M42 25h16v5H42z" fill="#1a1450"/><path d="M24 41h52v40H24z" fill="#ffd166"/><path d="M50 41h26v40H50z" fill="#ffb93d"/><path d="M29 81c1-9 8-12 21-12s20 3 21 12z" fill="#26315f"/><path d="M32 62c-2-26 38-26 36 0v8c0 4-3 5-6 5H38c-3 0-6-1-6-5z" fill="#3a8bff"/><path d="M50 43c11 0 19 6 18 19v8c0 4-3 5-6 5H50z" fill="#2458d8"/><path d="M36 56h28c3 0 4 2 4 5s-1 6-5 6H37c-4 0-5-3-5-6s1-5 4-5z" fill="#160f2b"/><path d="M38 59h9l-3 5h-7z" fill="#7ddcff"/><path d="M47 43h6v13h-6z" fill="#fff"/><path d="M24 87h34M24 94h22" stroke="#8a93c4" stroke-width="4"/><circle cx="72" cy="88" r="7" fill="#3ddc97"/><path d="M68.5 88l3 3 4.5-5.5" stroke="#fff" stroke-width="2.5" fill="none"/></g>`,
  },
  h1000: {
    bg: [
      "#2f8fe8",
      "#d5f3ff",
      '<path d="M-6 124l40-50 22 24 30-40 34 44 20-18 30 40v52H-6z" fill="#8fc8f0"/><g fill="#fff"><circle cx="34" cy="68" r="9"/><circle cx="46" cy="64" r="11"/><rect x="18" y="66" width="44" height="12" rx="6"/><circle cx="122" cy="56" r="9"/><rect x="104" y="56" width="44" height="11" rx="5.5"/></g><path d="M0 132c50-12 110-12 160 0v44H0z" fill="#fff"/>',
    ],
    o: `<g transform="translate(5 14) scale(.9)"><path d="M50 4v-24" stroke="#26315f" stroke-width="4" stroke-linecap="round"/><path d="M52-20l19 6-19 7z" fill="#ff3d5a"/>${[
      [14, 79],
      [50, 79],
      [86, 79],
      [32, 50],
      [68, 50],
      [50, 21],
    ]
      .map(
        ([x, y], i) =>
          `<g transform="translate(${x} ${y})"><path d="M0-20l18 9L0-2l-18-9z" fill="${i > 2 ? "#fff" : "#ffc27a"}"/><path d="M-18-11L0-2v20L-18 9z" fill="#e8954a"/><path d="M18-11L0-2v20L18 9z" fill="#a85a2c"/><path d="M-15-5L-3 1v12l-12-6zM15-5L3 1v12l12-6z" fill="none" stroke="#7a4020" stroke-width="2"/>${i > 2 ? '<path d="M-18-11L0-2v7l-4-5-4 4-4-8-6 2z" fill="#fff"/><path d="M18-11L0-2v7l5-6 4 3 4-7 5 1z" fill="#bcd3f5"/>' : ""}</g>`,
      )
      .join("")}</g>`,
  },
  marathon: {
    bg: [
      "#ff7a3d",
      "#ffd166",
      '<g stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".55"><path d="M18 60h26M12 78h18M22 96h14"/></g>' +
        floor("#26315f", "#3b4a8a") +
        '<g fill="#5a6cb8"><rect x="22" y="138" width="18" height="12" rx="3"/><rect x="46" y="138" width="18" height="12" rx="3"/><rect x="70" y="138" width="18" height="12" rx="3"/><rect x="94" y="138" width="18" height="12" rx="3"/><rect x="118" y="138" width="18" height="12" rx="3"/></g>',
    ],
    o: `<circle cx="8" cy="76" r="9" fill="#fff" opacity=".8"/><circle cx="-2" cy="66" r="7" fill="#fff" opacity=".6"/><circle cx="4" cy="86" r="6" fill="#fff" opacity=".9"/><g transform="rotate(-10 50 60)"><path d="M12 74c-2-20 2-34 8-40l14 6c4 3 8 1 12-2 8 14 22 20 38 24 10 3 12 8 12 14z" fill="#3a6cff"/><path d="M46 38c8 14 22 20 38 24 10 3 12 8 12 14H54z" fill="#2846c4"/><path d="M12 56c10 0 22 6 30 20H12z" fill="#f3f4ff"/><path d="M46 48l8-6M53 55l8-6M61 61l7-7" stroke="#fff" stroke-width="4" stroke-linecap="round"/><path d="M78 60c10 3 16 7 18 16H72c0-6 2-12 6-16z" fill="#ff5a6e"/><path d="M8 74h90c2 12-4 14-10 14H18C10 88 7 82 8 74z" fill="#fff"/><path d="M8 82h88c-2 5-5 6-8 6H18c-5 0-8-2-10-6z" fill="#bcc6f2"/></g>`,
  },
  snack: {
    bg: [
      "#17a08c",
      "#c8f5c8",
      '<g fill="#fff" opacity=".2"><path d="M0 20h27v27H0zM54 20h27v27H54zM108 20h27v27h-27zM27 47h27v27H27zM81 47h27v27H81zM135 47h27v27h-27zM0 74h27v27H0zM54 74h27v27H54zM108 74h27v27h-27z"/></g>' +
        floor("#0d6e66", "#1a8a7c") +
        '<ellipse cx="80" cy="130" rx="60" ry="9" fill="#f3f4ff"/>',
    ],
    o: `<path d="M50-12v32" stroke="#c98a4a" stroke-width="3.5" stroke-linecap="round"/><ellipse cx="50" cy="4" rx="10" ry="8" fill="#7ac943"/><circle cx="55" cy="4" r="3.5" fill="#ff5a6e"/><path d="M-3 46C-6 22 14 14 50 14s56 8 53 32z" fill="#f0a04a"/><path d="M50 14c36 0 56 8 53 32H50z" fill="#d07a30"/><path d="M20 34l8-12M42 32l7-12M64 32l7-11M86 35l5-9" stroke="#ffe0a8" stroke-width="5" stroke-linecap="round"/><path d="M0 52h100v26H0z" fill="#8a3a2e"/>${[
      ["#1fb87a", "A"],
      ["#ff4d66", "B"],
      ["#3a7bff", "X"],
      ["#f5a800", "Y"],
    ]
      .map(
        ([c, t], i) =>
          `<circle cx="${12.5 + i * 25}" cy="64" r="13" fill="${c}"/><text x="${12.5 + i * 25}" y="71" text-anchor="middle" font-size="18" font-weight="800" fill="#fff" font-family="Inter,sans-serif">${t}</text>`,
      )
      .join(
        "",
      )}<path d="M-5 43h110c2 8-8 10-13 5-5 6-13 6-18 0-5 6-13 6-18 0-5 6-13 6-18 0-5 6-13 6-18 0-5 6-13 6-18 0-3 4-9 2-7-5z" fill="#5bc236"/><path d="M-2 76h104v8c0 7-6 10-14 10H12C4 94-2 91-2 84z" fill="#f0a04a"/><path d="M50 76h52v8c0 7-6 10-14 10H50z" fill="#d07a30"/><path d="M0 75h100l-14 4-8 8-9-8H36l-9 8-8-8z" fill="#ffe14d"/>`,
  },
  "one-more-turn": {
    bg: [
      "#0d1240",
      "#3a3fa8",
      stars +
        '<path d="M46 56L-10 48v76l62-52z" fill="#d6e0ff" opacity=".5"/><path d="M0 128h160v48H0z" fill="#1a1f5a"/><path d="M20 128h30l-12 16H4zM80 128h30l4 16H78zM140 128h30v16h-22zM38 144h40l-2 18H26zM114 144h34l10 18h-40z" fill="#8f98e0"/>',
    ],
    o: `<g transform="translate(6)"><path d="M28 78c0-14 15-19 18-32-8 2-12 4-16 9-4 5-12 4-15-1s0-10 5-15c6-8 8-17 18-22l1-13 12 9c20 4 29 22 27 42-1 9-4 15-4 23z" fill="#f3f4ff"/><path d="M51 13c20 4 29 22 27 42-1 9-4 15-4 23H54c10-20 14-40-3-65z" fill="#bcc6f2"/><path d="M51 13c8 0 15 4 18 9l-3 1c6 3 10 9 11 14l-4 0c4 5 5 11 5 17l-5-2c2 5 1 11 0 15-2-24-8-42-22-54z" fill="#5b6cc8"/><path d="M22 78h58v8H22z" fill="#dfe6ff"/><path d="M51 78h29v8H51z" fill="#9aa5de"/><path d="M16 86h70v4c0 4-2 6-5 6H21c-3 0-5-2-5-6z" fill="#f3f4ff"/><path d="M51 86h35v4c0 4-2 6-5 6H51z" fill="#bcc6f2"/><circle cx="37" cy="36" r="4" fill="#26315f"/><circle cx="35.5" cy="34.5" r="1.5" fill="#fff"/><circle cx="19" cy="49" r="2" fill="#26315f"/><path d="M22 57c4 0 7-2 9-5" stroke="#8a93c4" stroke-width="2.5" fill="none"/><path d="M28 26c13-2 30 0 49 16" stroke="#ff5a6e" stroke-width="6" fill="none"/><g transform="rotate(-18 26 24)"><path d="M18 16h13v17H18z" fill="#c93350"/><path d="M12 14h8v21h-8z" fill="#26315f"/><path d="M9 16h4v17H9z" fill="#fff3b0"/></g></g>`,
  },
  monogamy: {
    bg: [
      "#35b6e6",
      "#d8f7ee",
      '<path d="M0 78c20-12 30-8 44-2 20-16 40-14 56-2 16-10 40-8 60 4v24H0z" fill="#6fcf9a"/><path d="M0 98h160v78H0z" fill="#1f8fd0"/><path d="M26 112h22M100 108h26M60 120h14" stroke="#9fe0ff" stroke-width="4" stroke-linecap="round"/><path d="M26 60h7v90h-7zM54 60h7v90h-7zM100 60h7v90h-7zM128 60h7v90h-7z" fill="#26315f"/><path d="M0 132h160v44H0z" fill="#4a3f78"/><path d="M0 132h160v5H0z" fill="#8a7cc0"/>',
    ],
    o: `<path d="M31 48V16a19 19 0 0 1 38 0v32" fill="none" stroke="#e9ecff" stroke-width="9"/><path d="M50-3a19 19 0 0 1 19 19v32" fill="none" stroke="#9aa5de" stroke-width="9"/><path d="M-20 14h140v11H-20z" fill="#3b4a8a"/><path d="M-20 14h140v4H-20z" fill="#7d8cd0"/><path d="M31 48V10" stroke="#e9ecff" stroke-width="9"/><path d="M50 100C18 82 4 66 6 50 8 34 34 28 50 46c16-18 42-12 44 4 2 16-12 32-44 50z" fill="#ff4d66"/><path d="M50 46c16-18 42-12 44 4 2 16-12 32-44 50z" fill="#cf2f55"/><circle cx="50" cy="60" r="7" fill="#4a1030"/><path d="M47 62h6l4 17H43z" fill="#4a1030"/><path d="M15 54c1-7 7-11 14-11" stroke="#ffb3bd" stroke-width="5" fill="none" stroke-linecap="round"/>`,
  },
  "second-job": {
    bg: [
      "#2f55b0",
      "#8fbcf5",
      '<g stroke="#fff" stroke-width="2" opacity=".25"><path d="M0 40h160M0 64h160M0 88h160M0 112h160M32 0v176M56 0v176M80 0v176M104 0v176M128 0v176"/></g><path d="M0 132h160v44H0z" fill="#26315f"/><path d="M10 132h16l-14 16H-4zM42 132h16l-14 16H28zM74 132h16l-14 16H60zM106 132h16l-14 16H92zM138 132h16l-14 16h-16z" fill="#ffd166"/>',
    ],
    o: `${pad("translate(-3 36) scale(1.29)")}<path d="M50 74l-13-3 3 13zM50 74l13-3-3 13z" fill="#fff"/><path d="M44 73h12l-2 9 7 21-11 11-11-11 7-21z" fill="#ff4d66"/><path d="M50 73h6l-2 9 7 21-11 11z" fill="#c93350"/><path d="M45 82h10" stroke="#8a1c3a" stroke-width="2.5"/><path d="M14 42C14 14 32 2 50 2s36 12 36 40z" fill="#ffd23d"/><path d="M50 2c18 0 36 12 36 40H50z" fill="#f0a81e"/><path d="M42 0h16v36H42z" fill="#fff0b8"/><path d="M50 0h8v36h-8z" fill="#ffd45c"/><path d="M8 38h84c7 0 8 11 0 11H8c-8 0-7-11 0-11z" fill="#ffc02e"/><path d="M50 38h42c7 0 8 11 0 11H50z" fill="#d98a12"/><path d="M23 30c1-8 5-13 11-17" stroke="#fff6d0" stroke-width="4" fill="none" stroke-linecap="round"/>`,
  },
  flight: {
    bg: [
      "#ffb48a",
      "#d4607c",
      '<g fill="#fff" opacity=".35"><rect x="-22" y="30" width="46" height="92" rx="22"/><rect x="136" y="30" width="46" height="92" rx="22"/></g><path d="M0 138h160v38H0z" fill="#8a3560"/>',
    ],
    o: `<rect x="12" y="-8" width="76" height="98" rx="34" fill="#fff"/><path d="M50-8h4a34 34 0 0 1 34 34v30a34 34 0 0 1-34 34h-4z" fill="#d5dbf5"/><rect x="20" y="0" width="60" height="82" rx="27" fill="#3aa8ff"/><path d="M20 26h60v32H20z" fill="#5fc0ff"/><path d="M20 48h12v5h12v4h36v-2a27 27 0 0 1-27 27h-6a27 27 0 0 1-27-27z" fill="#3ddc97"/><path d="M20 57h24v7h36a27 27 0 0 1-27 19h-6a27 27 0 0 1-27-27z" fill="#1fa870"/><path d="M56 56V32h5v5h4v-5h5v5h4v19z" fill="#ffeccd"/><path d="M66 37h4v0h4v19h-8z" fill="#e3b98a"/><path d="M62 47h6v9h-6z" fill="#7a3fd0"/><path d="M65 32V20l10 4-8 4v4z" fill="#ff3d5a"/><path d="M28 28h5v-4h10v4h5v6H28z" fill="#fff"/><path d="M21 17A28 28 0 0 1 47-1h6a28 28 0 0 1 26 18v2H21z" fill="#fff"/><path d="M40 13h20v4H40z" fill="#9aa5de"/><g fill="#ffd166"><circle cx="28" cy="41" r="4"/><circle cx="38" cy="43" r="4"/><circle cx="48" cy="48" r="4"/></g><path d="M-4 88h108v4c0 4-3 6-6 6H2c-3 0-6-2-6-6z" fill="#5a659f"/><path d="M-4 88h108v4H-4z" fill="#8a93c4"/><path d="M76 62h22l-3 26H79z" fill="#ffd166"/><path d="M87 62h11l-3 26h-8z" fill="#f0a030"/><path d="M90 62l5-16 7-2" stroke="#fff" stroke-width="3.5" fill="none"/>`,
  },
  transsib: {
    bg: [
      "#2f8a92",
      "#dcf5e4",
      '<g fill="#1c6a66"><path d="M30 60l18 34H38l16 34H6l16-34H12zM128 56l18 36h-10l16 36h-48l16-36h-10zM80 74l12 24h-6l12 30H62l12-30h-6z"/></g><path d="M0 126h160v50H0z" fill="#fff"/><path d="M0 127h160v5H0z" fill="#5a4a6a"/><path d="M20 132h8v6h-8zM42 132h8v6h-8zM64 132h8v6h-8zM86 132h8v6h-8zM108 132h8v6h-8zM130 132h8v6h-8z" fill="#8a6a5a"/>',
    ],
    o: `<g fill="#fff"><circle cx="80" cy="16" r="8"/><circle cx="66" cy="7" r="11"/><circle cx="46" cy="4" r="13"/><circle cx="24" cy="8" r="10"/></g><path d="M-20 80h64v5h-64z" fill="#26315f"/><path d="M4 36h30v42H4z" fill="#3a6cff"/><path d="M4 36h6v42H4z" fill="#8fb0ff"/><path d="M13 42h17v22H13z" fill="#ffe08a"/><path d="M21 45l3 6 6 1-5 4 1 6-5-3-5 3 1-6-4-4 6-1z" fill="#ff5a6e"/><path d="M-30 36h30v42h-30z" fill="#7a3fd0"/><path d="M-20 42h16v22h-16z" fill="#7ddcff"/><path d="M42 26h22v52H42z" fill="#ff5a6e"/><path d="M38 20h30v8H38z" fill="#26315f"/><path d="M47 34h12v14H47z" fill="#ffe08a"/><path d="M62 44h34v28H62z" fill="#e8455e"/><path d="M62 58h34v20H62z" fill="#b82c4c"/><path d="M66 49h26" stroke="#ff9aa6" stroke-width="3.5"/><path d="M70 44h3v34h-3zM82 44h3v34h-3z" fill="#26315f"/><path d="M84 28h10v16H84zM81 22h16v8H81z" fill="#26315f"/><path d="M71 44v-4c0-6 9-6 9 0v4z" fill="#26315f"/><path d="M94 42h6v32h-6z" fill="#26315f"/><circle cx="101" cy="50" r="4" fill="#fff3b0"/><path d="M40 74h60v8H40z" fill="#26315f"/><path d="M96 76h6l9 15H94z" fill="#ffd166"/>${[
      [-6, 86, 5],
      [10, 86, 5],
      [28, 86, 5],
      [50, 82, 10],
      [72, 82, 10],
      [89, 86, 6],
    ]
      .map(
        ([x, y, r]) =>
          `<circle cx="${x}" cy="${y}" r="${r}" fill="#160f2b"/><circle cx="${x}" cy="${y}" r="${r! / 2}" fill="#dfe6ff"/>`,
      )
      .join(
        "",
      )}<path d="M50 85h22" stroke="#ffd166" stroke-width="3.5" stroke-linecap="round"/>`,
  },
  "to-the-last-drop": {
    bg: [
      "#4a1f78",
      "#ff8a5a",
      '<path d="M30 84a50 50 0 0 1 100 0v46H30z" fill="#fff3d6"/><path d="M37 84a43 43 0 0 1 86 0v46H37z" fill="#26315f"/><path d="M37 86a43 43 0 0 1 9-28l9 7a32 32 0 0 0-6 21z" fill="#ff3d5a"/><path d="M80 41v11M111 54l-8 8M59 46l5 9M101 46l-5 9" stroke="#fff" stroke-width="4"/><path d="M82 77L43 70" stroke="#ffd166" stroke-width="6" stroke-linecap="round"/><circle cx="82" cy="77" r="7" fill="#fff"/>' +
        floor("#7a2f5c", "#b04a68"),
    ],
    o: `<path d="M9 74L2 91h-7M19 78l-3 13H9" stroke="#7ddcff" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M40 82V68c0-5 3-8 8-9l8-13c2-3 4-4 7-4h17c4 0 6 2 8 5l7 12c7 1 11 4 11 10v13z" fill="#3ddc97"/><path d="M40 72h66v10H40z" fill="#1fa870"/><path d="M57 58l6-10h7v10zM75 48h5l6 10H75z" fill="#d6f6ff"/><path d="M99 65h7v6h-7z" fill="#fff3b0"/><path d="M40 65h5v7h-5z" fill="#ff5a6e"/><circle cx="55" cy="82" r="10" fill="#160f2b"/><circle cx="55" cy="82" r="4.5" fill="#dfe6ff"/><circle cx="92" cy="82" r="10" fill="#160f2b"/><circle cx="92" cy="82" r="4.5" fill="#dfe6ff"/>${cube("translate(16 61) rotate(14) scale(.95)")}<path d="M26 66h14M27 73l13 2" stroke="#7ddcff" stroke-width="4.5" stroke-linecap="round"/><circle cx="12" cy="58" r="3" fill="#fff"/><circle cx="24" cy="61" r="3" fill="#fff"/><path d="M-4 40l-5 7a3 3 0 0 0 5 2zM4 30l-4 7a3 3 0 0 0 5 2z" fill="#7ddcff"/>`,
  },
} satisfies Record<string, Art>;
