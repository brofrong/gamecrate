import { floor } from "./kit";
import type { Art } from "./kit";

/** Розетка-мордочка: два отверстия — глаза. */
const socket = (x: number, c: string, mouth: string) =>
  `<g transform="translate(${x} 64)"><circle r="16" fill="#8a94c8"/><circle cy="1.5" r="14.5" fill="${c}"/><circle cx="-6" cy="-3" r="3.5" fill="#160f2b"/><circle cx="6" cy="-3" r="3.5" fill="#160f2b"/>${mouth}</g>`;

export const tech = {
  phoenix: {
    bg: [
      "#170d45",
      "#a32c6c",
      '<circle cx="80" cy="86" r="56" fill="#ff8a5a" opacity=".2"/><circle cx="80" cy="86" r="38" fill="#ffc07a" opacity=".2"/><path d="M0 146c20-2 40-12 80-12s60 10 80 12v30H0z" fill="#2c1048"/><path d="M36 126h0M126 122h0M58 34h0M104 38h0" stroke="#ffc23d" stroke-width="4.5" stroke-linecap="round"/>',
    ],
    o: `<g fill="none" stroke-width="6.6" stroke-linecap="round"><path d="M4.7 65.7L-1.7 66.5Q-7 68.4 -9 58Q-4.4 54.5 -1.4 55.3Q-9 55.3 -8.3 43.7Q-1.6 42.4 2.3 45Q-8.3 41 -4.6 28.3Q4.4 31 9 36Q-3 26 4.6 14Q14 21 18 29Q9.3 16 20 6Q27 16 28.6 25.6L29.7 32A30.5 30.5 0 0 0 4.7 65.7z" fill="#ff5a3d"/><path d="M12 61A23 23 0 0 1 32 39" stroke="#ff9a2e"/><path d="M22.5 61A12.5 12.5 0 0 1 34 49.5" stroke="#ffe07a"/><path d="M35 62h0" stroke="#ffe07a" stroke-width="10"/><path d="M95.3 65.7L101.7 66.5Q107 68.4 109 58Q104.4 54.5 101.4 55.3Q109 55.3 108.3 43.7Q101.6 42.4 97.7 45Q108.3 41 104.6 28.3Q95.6 31 91 36Q103 26 95.4 14Q86 21 82 29Q90.7 16 80 6Q73 16 71.4 25.6L70.3 32A30.5 30.5 0 0 1 95.3 65.7z" fill="#d9364a"/><path d="M88 61A23 23 0 0 0 68 39" stroke="#f0742a"/><path d="M77.5 61A12.5 12.5 0 0 0 66 49.5" stroke="#ffbe3a"/><path d="M65 62h0" stroke="#ffbe3a" stroke-width="10"/></g><path d="M50 70C34 79 19.7 82.7 17.5 104C28 103 38.3 85.6 50 70z" fill="#ff5a3d"/><path d="M50 70C66 79 80.3 82.7 82.5 104C72 103 61.7 85.6 50 70z" fill="#d9364a"/><path d="M50 70C40.3 85 28.5 93.4 34.6 111.7C44.4 107 47.4 88.5 50 70z" fill="#ff9a2e"/><path d="M50 70C59.7 85 71.5 93.4 65.4 111.7C55.6 107 52.6 88.5 50 70z" fill="#f0742a"/><path d="M50 74c7 12 8 24 0 38-8-14-7-26 0-38z" fill="#ffe07a"/><path d="M42 15c1 10 2 15-1 21-6 9-6 24-2 33 3 7 8 10 11 17 3-7 8-10 11-17 4-9 4-24-2-33-2-5-2-10-1-16z" fill="#ffd84a"/><path d="M50 15l8 5c-1 6-1 11 1 16 6 9 6 24 2 33-3 7-8 10-11 17z" fill="#ffab2e"/><path d="M41 44c-4 7-3 16 0 22" stroke="#fff0a8" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M43 46c4 5 10 5 14 0M43 57c4 5 10 5 14 0M45 68c3 4 7 4 10 0" stroke="#ff7a2e" stroke-width="3.2" fill="none" stroke-linecap="round"/><path d="M43 22C36 20 30 15 28 7c4 3 7 3 10 2-4-5-5-12-3-19 3 6 6 9 9 9 0-5 2-9 5-12 1 6 7 11 7 21z" fill="#ff5a3d"/><path d="M41 15c0-6 4-10 10-10 5 0 8 3 9 6 6 0 11 4 11 13-4-4-8-4-12-3-2 5-18 4-18-6z" fill="#ffd84a"/><path d="M59 10c7 0 12 5 12 14-4-4-8-4-13-3z" fill="#fff3d6"/><circle cx="53" cy="14.5" r="3" fill="#2a1040"/><path d="M48.5 10l8 1.8" stroke="#e0602a" stroke-width="2.8" stroke-linecap="round"/>`,
  },
  crystal: {
    bg: [
      "#043048",
      "#0a8a8f",
      '<path d="M20 20l30 60-44 30zM140 20l-20 70 40 30zM60 176l24-50 30 50z" fill="#7ff5ea" opacity=".13"/><path transform="translate(124 112) scale(1)" d="M0-6L1.5-1.5 6 0 1.5 1.5 0 6-1.5 1.5-6 0-1.5-1.5z" fill="#c9fff6"/>',
    ],
    o: `<g fill="none" stroke-linejoin="round"><path d="M37 56L12 72l20 25 40-11 44 18" stroke="#2f9fe0" stroke-width="19"/><path d="M37 56L12 72l20 25 40-11 44 18" stroke="#a5f0ff" stroke-width="12"/><path d="M37 53L10 70M32 94l40-11 42 17" stroke="#fff" stroke-width="3" opacity=".9"/></g><g stroke-linecap="round" fill="none"><path d="M27 62l-5 3M18 80l5 6M46 93l9-2.5M80 90l9 3.5" stroke="#ff8a2e" stroke-width="8"/><path d="M22 65h0M23 86h0M55 90.5h0M89 93.5h0" stroke="#ffe66a" stroke-width="8"/></g><g transform="translate(63 36) rotate(-38)"><path d="M-38-10h16v20h-16z" fill="#58c8f2"/><path d="M-38 0h16v10h-16z" fill="#2f8fd8"/><path d="M20-20h-14L-24-34v7l16 9h28z" fill="#e6fdff"/><path d="M-25-20h54l5 5v30l-5 5h-54z" fill="#9deeff"/><path d="M-25 0h59v15l-5 5h-54z" fill="#4fbdf0"/><path d="M-25-20l13 9v22l-13 9z" fill="#d9fbff"/><path d="M-25 20l13-9V0h-13z" fill="#8fdcf8"/><path d="M-25-20h40l-8 9h-19z" fill="#fff"/><path d="M-25 20h40l-8-9h-19z" fill="#2f8fd8"/><path d="M-12 11L7-11v22z" fill="#7fd6f7"/><path d="M17-20h12l5 5v30l-5 5H17z" fill="#1f6fb8"/><path d="M19-14.5h15M19-5h15M19 4.5h15M19 14h15" stroke="#ffd84a" stroke-width="5.5"/></g><path transform="translate(22 12) scale(1.4)" d="M0-6L1.5-1.5 6 0 1.5 1.5 0 6-1.5 1.5-6 0-1.5-1.5z" fill="#fff"/>`,
  },
  phone: {
    bg: [
      "#ffd23a",
      "#c8f06a",
      '<path d="M80 100L20 10h26zM80 100l60-90h-26zM80 100L0 96V66zM80 100l80-4V66z" fill="#fff" opacity=".3"/>' +
        floor("#5a9a3a", "#7cba4c"),
    ],
    o: `<path d="M12 28C7 15 9 3 19-5c-1 10 6 14 17 17z" fill="#ff6a2e"/><path d="M88 28c5-13 3-25-7-33 1 10-6 14-17 17z" fill="#d23c1c"/><path d="M40 14l1-15 7 8 4-15 5 14 6-6-2 14z" fill="#7d42ea"/><rect x="28" y="54" width="44" height="56" rx="7" fill="#26315f"/><path d="M50 54h15c4 0 7 3 7 7v42c0 4-3 7-7 7H50z" fill="#171d45"/><path d="M33 60h34v41H33z" fill="#8ff0ff"/><path d="M50 60h17v41H50z" fill="#5fd0f5"/><path d="M45 105.5h10" stroke="#8a94d8" stroke-width="3" stroke-linecap="round"/><path d="M40 88c1-12-3-16-14-18C4 67-4 56-3 42-1 20 20 8 50 8s51 12 53 34c1 14-7 25-29 28-11 2-15 6-14 18-4 5-16 5-20 0z" fill="#9a5cff"/><path d="M50 8c30 0 51 12 53 34 1 14-7 25-29 28-11 2-15 6-14 18-2 3-6 4-10 4z" fill="#6f35dc"/><g transform="translate(0 6)"><circle cx="35" cy="21" r="13" fill="#fff"/><circle cx="68" cy="21" r="10" fill="#fff"/><circle cx="38" cy="23" r="6" fill="#160f2b"/><circle cx="66" cy="23" r="5" fill="#160f2b"/><path d="M11 38c24 6 54 6 78 0-3 32-75 32-78 0z" fill="#2a0f4a"/><path d="M34 57c6-7 26-7 32 0-8 5-24 5-32 0z" fill="#ff5a7e"/><path d="M16 39l13 2-5 10zM34 42h13l-6 11zM53 42h13l-7 11zM71 41l13-2-7 12z" fill="#fff"/></g><path d="M6 60c-4 16 2 28 17 27" fill="none" stroke="#b684ff" stroke-width="10" stroke-linecap="round"/><path d="M94 60c4 16-2 28-17 27" fill="none" stroke="#5524b8" stroke-width="10" stroke-linecap="round"/><path d="M25 82h8M25 88h9M25 94h7" stroke="#b684ff" stroke-width="5" stroke-linecap="round"/><path d="M75 82h-8M75 88h-9M75 94h-7" stroke="#5524b8" stroke-width="5" stroke-linecap="round"/>`,
  },
  portal: {
    bg: [
      "#7a1470",
      "#ff6a9a",
      '<circle cx="80" cy="88" r="68" fill="#fff" opacity=".1"/><circle cx="80" cy="88" r="44" fill="#fff" opacity=".1"/>',
    ],
    o: `<g transform="translate(4 5) scale(.93)"><path d="M-9 8h66v52H-9z" fill="#26315f"/><path d="M-4 13h56v42H-4z" fill="#4a30d8"/><ellipse cx="24" cy="34" rx="25" ry="19" fill="#6f7cff"/><ellipse cx="24" cy="34" rx="19" ry="14" fill="#8ff0ff"/><ellipse cx="24" cy="34" rx="14" ry="9" fill="#160f3c"/><path d="M-9 60h66l7 13h-80z" fill="#c3cdf0"/><path d="M-16 73h80v5h-80z" fill="#8a94d8"/><path d="M-3 63h54l3 6H-6z" fill="#7a86c8"/><path d="M14 36c2-5 18-5 20 0l3 84H7z" fill="#ffb03a"/><path d="M25 32c5 0 8 1 9 4l3 84H25z" fill="#e8821c"/><path d="M12.5 58h22.8l.4 9H11.8zM10.6 78h25.6l.4 9H9.9z" fill="#fff"/><g transform="rotate(7 80 60)"><rect x="60" y="22" width="42" height="74" rx="7" fill="#26315f"/><path d="M81 22h14c4 0 7 3 7 7v60c0 4-3 7-7 7H81z" fill="#171d45"/><path d="M65 29h32v58H65z" fill="#4a30d8"/><path d="M76 92h10" stroke="#8a94d8" stroke-width="3" stroke-linecap="round"/><ellipse cx="81" cy="66" rx="16" ry="15" fill="#6f7cff"/><ellipse cx="81" cy="66" rx="14" ry="11" fill="#8ff0ff"/><ellipse cx="81" cy="66" rx="11" ry="7" fill="#160f3c"/></g><g transform="translate(78 36) rotate(-8) scale(1.3)"><path d="M-8 8H8v15c-3 4-13 4-16 0z" fill="#ffb03a"/><path d="M0 8h8v15c-2 2-5 3-8 3z" fill="#e8821c"/><path d="M-7-10l-3-9M-2.5-10v-14M2.5-10l2-13M7-8l5-10M-7 0l-9-7" stroke="#ffcf9e" stroke-width="4.6" stroke-linecap="round"/><path d="M-9.5-10H9.5V0c0 5-3 8-9.5 8s-9.5-3-9.5-8z" fill="#ffcf9e"/><path d="M-10 6h20v6h-20z" fill="#fff"/></g></g>`,
  },
  "three-devices": {
    bg: [
      "#148a6a",
      "#8fe8a8",
      '<path d="M0 60h160v3H0zM0 96h160v3H0zM60 0h3v60h-3zM98 63h3v33h-3zM40 63h3v33h-3z" fill="#fff" opacity=".25"/>' +
        floor("#0f5a5a", "#1a7a70"),
    ],
    o: `<path d="M14 46C4 6 36 32 42 20 46 8 30 6 28 14c-2 12 26 12 32-4" fill="none" stroke="#26315f" stroke-width="6" stroke-linecap="round"/><g transform="translate(62 5) rotate(30)"><path d="M-5-10v-11M5-10v-11" stroke="#e6ecff" stroke-width="4" stroke-linecap="round"/><path d="M-11-11h22v10c0 6-4 10-8 10h-6c-4 0-8-4-8-10z" fill="#ff4f68"/><path d="M0-11h11v10c0 6-4 10-8 10H0z" fill="#c42f50"/></g><path d="M2 86v10M98 86v10" stroke="#26315f" stroke-width="11"/><rect x="-7" y="46" width="114" height="46" rx="13" fill="#aab6e0"/><rect x="-7" y="42" width="114" height="44" rx="13" fill="#fff"/><path d="M50 42h44c7 0 13 6 13 13v18c0 7-6 13-13 13H50z" fill="#d6def8"/>${socket(14, "#4ab4ff", '<path d="M-6 5c2 6 10 6 12 0z" fill="#160f2b"/>')}${socket(50, "#ffd04a", '<circle cy="7" r="3.5" fill="#160f2b"/>')}${socket(86, "#ff7aa8", '<path d="M-6 6h12" stroke="#160f2b" stroke-width="2.5" stroke-linecap="round"/><path d="M0 6h6v3c0 4-6 4-6 0z" fill="#e02848"/>')}`,
  },
  patience: {
    bg: [
      "#3b49b8",
      "#b79af0",
      '<g fill="#ffb04a"><path d="M34 60c8-2 12 4 10 10-8 2-12-4-10-10zM126 54c8 0 11 6 8 12-8 0-11-6-8-12zM102 46c6-3 11 1 11 7-6 3-11-1-11-7z"/></g><path d="M0 128h160v48H0z" fill="#5b3a86"/><path d="M0 128h160v5H0z" fill="#8d62b8"/>',
    ],
    o: `<path d="M2 80h9v22H2zM89 80h9v22h-9z" fill="#26315f"/><path d="M-6 34h112v10H-6zM-6 48h112v10H-6z" fill="#c9783a"/><path d="M50 34h56v10H50zM50 48h56v10H50z" fill="#a45a2a"/><path d="M-9 74h118v9H-9z" fill="#e8964e"/><path d="M50 74h59v9H50z" fill="#b96a30"/><g stroke="#f3f1ff" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M50 34v12M28 45h44M28 45L6 60l10 6M72 45l22 15-10 6M38 78v24M62 78v24"/></g><path d="M26 104c0-6 8-8 15-6v8H26zM74 104c0-6-8-8-15-6v8h15z" fill="#f3f1ff"/><path d="M14 48l36 5v32l-36-5z" fill="#fff6dc"/><path d="M86 48l-36 5v32l36-5z" fill="#e2d3ae"/><path d="M20 55l24 3.5M56 58.5L80 55" stroke="#26315f" stroke-width="5"/><path d="M20 64l10 1.5M20 71l10 1.5M56 67l24-3.5M56 74l24-3.5" stroke="#8d83a0" stroke-width="3"/><path d="M34 63l11 1.5v12L34 75z" fill="#ff7a5a"/><path d="M12 60h7M12 66h7M81 60h7M81 66h7" stroke="#f3f1ff" stroke-width="4.5" stroke-linecap="round"/><path d="M50-4c13 0 20 8 20 19 0 7-3 10-6 13v8c0 3-2 4-4 4H40c-2 0-4-1-4-4v-8c-3-3-6-6-6-13C30 4 37-4 50-4z" fill="#fff"/><path d="M50-4c13 0 20 8 20 19 0 7-3 10-6 13v8c0 3-2 4-4 4H50z" fill="#d3cdf0"/><circle cx="42" cy="17" r="5.5" fill="#26215a"/><circle cx="59" cy="17" r="5.5" fill="#26215a"/><path d="M50.5 22l3 6h-6z" fill="#26215a"/><path d="M44 33v7M50.5 33v7M57 33v7" stroke="#26215a" stroke-width="2.5"/>`,
  },
  toaster: {
    bg: [
      "#ffd166",
      "#ff9a5a",
      '<g fill="#fff" opacity=".25"><path d="M10 40h20v20H10zM50 40h20v20H50zM90 40h20v20H90zM130 40h20v20h-20zM30 60h20v20H30zM70 60h20v20H70zM110 60h20v20h-20z"/></g>' +
        floor("#a8443c", "#c4564a"),
    ],
    o: `<g stroke="#fff" stroke-width="4" stroke-linecap="round"><path d="M24 36l-6-12M80 36l6-12M16 44L6 38"/></g><g transform="rotate(8 50 26)"><path d="M30 0h40v46H30z" fill="#8a93b8"/><path d="M50 0h20v46H50z" fill="#6a739a"/><path d="M35 8h30v22H35z" fill="#3cc2ff"/><path d="M35 30l9-11 7 7 5-5 9 9z" fill="#3ddc97"/><circle cx="57" cy="14" r="3" fill="#fff3b0"/></g><path d="M4 60c0-12 8-18 18-18h56c10 0 18 6 18 18v22c0 6-4 10-10 10H14C8 92 4 88 4 82z" fill="#e9edff"/><path d="M50 42h28c10 0 18 6 18 18v22c0 6-4 10-10 10H50z" fill="#b8c2ea"/><path d="M22 42h56v5H22z" fill="#26315f"/><path d="M94 56h8v8h-8z" fill="#ff5a6e"/><circle cx="36" cy="64" r="4" fill="#26315f"/><circle cx="60" cy="64" r="4" fill="#26315f"/><path d="M41 72c3 6 11 6 14 0" stroke="#26315f" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M16 92h12v4H16zM72 92h12v4H72z" fill="#26315f"/>`,
  },
  mover: {
    bg: [
      "#ff7fa2",
      "#ffd0b8",
      '<path d="M24 30v98M52 16v112M80 10v118M108 16v112M136 30v98" stroke="#fff" stroke-width="8" opacity=".16"/><path d="M0 128h160v48H0z" fill="#8a4a7a"/><path d="M0 128h160v5H0z" fill="#a8609a"/>',
    ],
    o: `<g transform="translate(50 66) rotate(-8) scale(.82) translate(-52 -65)"><path d="M20 58h10v7H20zM74 58h10v7H74z" fill="#5a2a18"/><path d="M14-8h76v68H14z" fill="#d98544"/><path d="M52-8h38v68H52z" fill="#b0622e"/><path d="M9-15h86v9H9z" fill="#f2a45e"/><path d="M52-15h43v9H52z" fill="#c9783a"/><path d="M20-1h28v40H20zM56-1h28v40H56z" fill="none" stroke="#7a3d1c" stroke-width="3.5"/><path d="M20 45h28v9H20zM56 45h28v9H56z" fill="#7a3d1c"/><path d="M44 19h0M60 19h0M34 49.5h0M70 49.5h0" stroke="#ffd166" stroke-width="5.5" stroke-linecap="round"/><path d="M27 5v14" stroke="#ffd9a8" stroke-width="4" stroke-linecap="round"/></g><path d="M43 96l-8 11h-8M57 96l6 11h8" stroke="#26315f" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><g transform="translate(50 84) scale(.88)"><path d="M0-20l18 9L0-2l-18-9z" fill="#7ddcff"/><path d="M-18-11L0-2v20L-18 9z" fill="#3a8bff"/><path d="M18-11L0-2v20L18 9z" fill="#5535e6"/></g><path d="M35 86L22 70M65 86l13-24" stroke="#26315f" stroke-width="5.5" stroke-linecap="round"/><path d="M39 82l6 4.5-6 2M61 82l-6 4.5 6 2" stroke="#fff" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M46.5 95c2-3 5-3 7 0" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M90 76c6 7 5 12 0 12s-6-5 0-12zM12 80c5 6 4 10 0 10s-5-4 0-10z" fill="#3aa8ff"/>`,
  },
  grill: {
    bg: [
      "#4aa8ff",
      "#d5f2ff",
      '<circle cx="122" cy="52" r="14" fill="#fff0a0"/><path d="M0 122c40-10 110-10 160 0v54H0z" fill="#58b85e"/><path d="M0 136c50-8 110-8 160 2v38H0z" fill="#3c9a50"/>',
    ],
    o: `<path d="M12 80L4 106M88 80l8 26" stroke="#26315f" stroke-width="6" stroke-linecap="round"/><path d="M34 12c-8-8 6-12-1-21M66 12c-8-8 6-12-1-21" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M4 46c2-10 8-8 8-16 7 4 7 10 10 12 2-6 6-6 6-14 9 6 6 12 12 14 4-4 4-8 10-14 3 8 8 8 10 14 4-4 4-8 10-12 0 8 5 8 8 14 4-4 2-8 8-12 2 8 10 8 10 16v6H4z" fill="#ff8a2e"/><path d="M5 44h90v10H5z" fill="#8a1f2a"/><g stroke-width="13" stroke-linecap="round"><path d="M12 47h0M42 48h0M72 47h0" stroke="#ff5a3d"/><path d="M27 48h0M57 47h0M88 48h0" stroke="#ffc23d"/></g><path d="M-1 39h102" stroke="#e9edff" stroke-width="4" stroke-linecap="round"/><path d="M22 84h40v7H22z" fill="#ffc83a"/><rect x="0" y="50" width="100" height="36" rx="5" fill="#3d4780"/><path d="M50 50h45a5 5 0 0 1 5 5v26a5 5 0 0 1-5 5H50z" fill="#2a3160"/><path d="M-7 46h8v44h-8z" fill="#8a93c0"/><g fill="#141a3c"><circle cx="26" cy="68" r="15"/><circle cx="74" cy="68" r="15"/></g><path d="M26 68q-5.2 -6.1 0 -12M26 68q4.2 -6.8 11.4 -3.7M26 68q7.8 1.9 7.1 9.7M26 68q.6 8 -7.1 9.7M26 68q-7.4 3 -11.4 -3.7M74 68q-5.2 -6.1 0 -12M74 68q4.2 -6.8 11.4 -3.7M74 68q7.8 1.9 7.1 9.7M74 68q.6 8 -7.1 9.7M74 68q-7.4 3 -11.4 -3.7" stroke="#8fa4ff" stroke-width="5.5" fill="none" stroke-linecap="round"/><circle cx="26" cy="68" r="4" fill="#fff"/><circle cx="74" cy="68" r="4" fill="#fff"/><path d="M46 57h8v22h-8z" fill="#3ddc97"/><path d="M18 22c10 14 54 14 64 0" stroke="#8a2a20" stroke-width="22" fill="none" stroke-linecap="round"/><path d="M18 21c10 13 54 13 64 0" stroke="#e8573a" stroke-width="17" fill="none" stroke-linecap="round"/><path d="M33 23l-4 10M46 26l-3 11M59 26l-2 11M71 23l0 10" stroke="#8a2a20" stroke-width="4" stroke-linecap="round"/><path d="M18 17c5 6 12 8 18 9" stroke="#ffb09a" stroke-width="4" fill="none" stroke-linecap="round"/>`,
  },
} satisfies Record<string, Art>;
