import { cube, floor, pad, spark, stars } from "./kit";
import type { Art } from "./kit";

export const first = {
  "first-launch": {
    bg: [
      "#2a5cff",
      "#8a5bff",
      stars +
        '<circle cx="120" cy="56" r="13" fill="#ffd9f4"/><circle cx="116" cy="53" r="3" fill="#e3a9dc"/><path d="M10 140c20-22 44-20 62-8 18-14 50-14 80 6v40H10z" fill="#c9d4ff"/><path d="M10 152c30-14 50-10 70 0 24-12 46-8 72 2v24H10z" fill="#f3f4ff"/>',
    ],
    o: `<g transform="rotate(24 50 50)"><path d="M40 68h20c0 13-6 17-10 28-4-11-10-15-10-28z" fill="#ff8a2e"/><path d="M45 68h10c0 8-3 11-5 17-2-6-5-9-5-17z" fill="#ffe08a"/><path d="M36 46L21 71l16-5z" fill="#ff5a6e"/><path d="M64 46l15 25-16-5z" fill="#c93350"/><path d="M50 6c16 15 18 38 14 61H36C32 44 34 21 50 6z" fill="#f3f4ff"/><path d="M50 6c16 15 18 38 14 61H50z" fill="#bcc6f2"/><path d="M50 6c8 7 12.5 15.5 14.7 25H35.3C37.5 21.5 42 13 50 6z" fill="#ff5a6e"/><path d="M50 6c8 7 12.5 15.5 14.7 25H50z" fill="#c93350"/><circle cx="50" cy="45" r="8.5" fill="#3a6cff" stroke="#26315f" stroke-width="3"/><path d="M45 43a6 6 0 0 1 5-4" stroke="#bfe6ff" stroke-width="2.5" fill="none" stroke-linecap="round"/></g>`,
  },
  unboxing: {
    bg: [
      "#101a5e",
      "#3b2fb8",
      stars +
        '<path d="M80 100L10 20h34zM80 100l70-80h-34zM80 100L66 0h28z" fill="#7fe0ff" opacity=".16"/>',
    ],
    o: `<path d="M58 30l34-10 6 22-32 12z" fill="#7ddcff"/><path d="M65 34l22-7 3 11-21 8z" fill="#4db4f5"/><path d="M16 56l34-16 34 16-34 16z" fill="#fff3b0"/><path d="M20 56L6 6h88L80 56z" fill="#fff3b0" opacity=".45"/><path d="M34 56L30 12h40l-4 44z" fill="#fffbe0" opacity=".6"/><path d="M16 56l34 16v26L16 82z" fill="#3a8bff"/><path d="M84 56L50 72v26l34-16z" fill="#5535e6"/><path d="M22 64l22 10v5L22 69zM78 64L56 74v5l22-10z" fill="#fff" opacity=".35"/>${spark(30, 26, 1.2)}${spark(58, 14, 0.9)}${spark(44, 38, 0.7)}`,
  },
  "steam-link": {
    bg: [
      "#ff9f5a",
      "#e2557a",
      '<circle cx="118" cy="52" r="20" fill="#ffe3a8"/>' +
        floor("#8a2f5c", "#a63e6c"),
    ],
    o: `<path d="M36 34V22h28v12" fill="none" stroke="#6b3518" stroke-width="7" stroke-linejoin="round"/><rect x="8" y="34" width="84" height="56" rx="9" fill="#d98544"/><path d="M50 34h33a9 9 0 0 1 9 9v38a9 9 0 0 1-9 9H50z" fill="#b86631"/><path d="M22 34h7v56h-7zM71 34h7v56h-7z" fill="#6b3518"/><g transform="rotate(-9 44 52)"><rect x="33" y="41" width="22" height="22" rx="3" fill="#3cc2ff"/><path d="M38 58v-7a6 6 0 0 1 12 0v7l-3-2-3 2-3-2z" fill="#fff"/><circle cx="42" cy="51" r="1.4" fill="#16305f"/><circle cx="46" cy="51" r="1.4" fill="#16305f"/></g><circle cx="59" cy="74" r="10" fill="#5535e6"/><path d="M59 67l2 5h5l-4 3 1.5 5-4.5-3-4.5 3 1.5-5-4-3h5z" fill="#ffd166"/><path d="M36 71c3-5 9-1 5 4l-5 5-5-5c-4-5 2-9 5-4z" fill="#ff5a6e"/><path d="M14 40h4v4h-4zM82 40h4v4h-4zM14 80h4v4h-4zM82 80h4v4h-4z" fill="#ffd166"/>`,
  },
  "epic-link": {
    bg: [
      "#58c4ff",
      "#b8ecff",
      '<path d="M20 60c4-12 20-10 22 0 10-2 12 12 2 12H18c-10 0-8-12 2-12zM112 48c4-10 18-8 20 0 9 0 10 11 1 11h-22c-9 0-8-11 1-11z" fill="#fff"/><path d="M0 134c40-14 110-14 160 0v42H0z" fill="#54b06a"/><path d="M0 144c50-10 110-10 160 2v30H0z" fill="#3b9155"/>',
    ],
    o: `<path d="M66 18h10v20H66z" fill="#8a4b3a"/><path d="M16 46h68v46H16z" fill="#ffeccd"/><path d="M50 46h34v46H50z" fill="#e3c8a0"/><path d="M4 50L50 12l46 38-6 6L50 24 10 56z" fill="#e8566a"/><path d="M50 12l46 38-6 6-40-32z" fill="#b93a55"/><circle cx="50" cy="42" r="7" fill="#7ddcff" stroke="#fff" stroke-width="3"/><path d="M24 62h18v30H24z" fill="#3a6cff"/><path d="M27 66h12v9H27z" fill="#7da0ff"/><path d="M58 92V70a9 9 0 0 1 18 0v22z" fill="#ff8a2e"/><path d="M62 74a5 5 0 0 1 10 0v5H62z" fill="#ffd9a0"/><circle cx="39" cy="80" r="1.8" fill="#ffd166"/><circle cx="61" cy="84" r="1.8" fill="#fff"/>`,
  },
  "both-stores": {
    bg: [
      "#0b6f7c",
      "#7be0c0",
      '<path d="M0 26h160v6H0z" fill="#064a55"/><path d="M0 26h160v2H0z" fill="#2fa3a8"/><path d="M0 132c50-10 110-10 160 0v44H0z" fill="#0d5f6b"/>',
    ],
    o: `<path d="M50 14V4c0-4 7-4 7-9s-9-8-13-2" stroke="#f3f4ff" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M30 15C12 18 6 34 0 72l18 5c3-16 7-24 14-32z" fill="#ffc83d"/><path d="M70 15c18 3 24 19 30 57l-18 5c-3-16-7-24-14-32z" fill="#d98a12"/><path d="M0 70l18 5-1 9-19-5zM100 70l-18 5 1 9 19-5z" fill="#26315f"/><path d="M28 16l12-5h20l12 5c4 24 4 50 3 74H25c-1-24-1-50 3-74z" fill="#ffd45c"/><path d="M50 11h10l12 5c4 24 4 50 3 74H50z" fill="#f0a81e"/><path d="M25 86h50v8H25z" fill="#26315f"/><path d="M40 10h20L50 28z" fill="#26315f"/><path d="M40 8l-7 8 9 14 8-7zM60 8l7 8-9 14-8-7z" fill="#fff0b8"/><path d="M50 26v60" stroke="#8a5208" stroke-width="3" stroke-dasharray="3 2"/><g transform="rotate(-9 36 56)"><path d="M26 34h20v28H26z" fill="#ff5a6e"/><path d="M26 34h4v28h-4z" fill="#ff9aa6"/><path d="M33 34h3v5h-3zM39 34h3v5h-3z" fill="#a81f45"/><path d="M30 42h13v18H30z" fill="#ffe08a"/><path d="M30 55l5-7 4 4 4-3v11H30z" fill="#1fa870"/></g><g transform="rotate(9 64 56)"><path d="M54 34h20v28H54z" fill="#3a6cff"/><path d="M54 34h4v28h-4z" fill="#8fb0ff"/><path d="M61 34h3v5h-3zM67 34h3v5h-3z" fill="#1a2f9c"/><path d="M58 42h13v18H58z" fill="#fff"/><path d="M61 54v-4a3.5 3.5 0 0 1 7 0v4z" fill="#ff5a6e"/></g><path d="M24 58h23v20c0 3-2 5-5 5H29c-3 0-5-2-5-5z" fill="#ffc02e"/><path d="M53 58h23v20c0 3-2 5-5 5H58c-3 0-5-2-5-5z" fill="#d98a12"/><path d="M24 58h23v6H24z" fill="#fff0b8"/><path d="M53 58h23v6H53z" fill="#ffd45c"/>`,
  },
  tuner: {
    bg: [
      "#a32c8c",
      "#ff9c8f",
      '<g fill="none" stroke="#fff" stroke-width="5" opacity=".22"><circle cx="96" cy="60" r="26"/><circle cx="96" cy="60" r="44"/><circle cx="96" cy="60" r="62"/></g>' +
        floor("#6b1f63", "#8a2c7c"),
    ],
    o: `<path d="M14 22h72v14H14z" fill="#26315f"/><g stroke-width="4" stroke-linecap="round"><path d="M22 29h8M36 29h8" stroke="#3ddc97"/><path d="M76 29h3" stroke="#ff5a6e"/></g><path d="M14 34h72l16 44H-2z" fill="#5b6fc4"/><path d="M50 34h36l16 44H50z" fill="#4354a0"/><path d="M-2 78h104v10a5 5 0 0 1-5 5H3a5 5 0 0 1-5-5z" fill="#36448c"/><path d="M50 78h52v10a5 5 0 0 1-5 5H50z" fill="#26315f"/><g stroke="#1a2150" stroke-width="4" stroke-linecap="round"><path d="M23 42l-7 30M40 42l-3 30M79 42l7 30"/></g><path d="M12 58h16v11H12z" fill="#c99a1e"/><path d="M12 55h16v9H12z" fill="#ffd166"/><path d="M31 46h16v11H31z" fill="#1f9c6c"/><path d="M31 43h16v9H31z" fill="#3ddc97"/><path d="M75 60h16v11H75z" fill="#1d83c4"/><path d="M75 57h16v9H75z" fill="#3cc2ff"/><path d="M14 59h12M33 47h12M77 61h12" stroke="#fff" stroke-width="2.5"/><ellipse cx="61" cy="62" rx="14" ry="9" fill="#ff5a6e"/><ellipse cx="61" cy="61" rx="10" ry="6" fill="#160f2b"/><path d="M57 62l1-46h9l-1 46z" fill="#8791c9"/><path d="M62 62V16h5l-1 46z" fill="#5a659f"/><path d="M41 6v8c0 14 42 14 42 0V6z" fill="#171c40"/><ellipse cx="62" cy="6" rx="21" ry="11" fill="#3a4478"/><ellipse cx="62" cy="6" rx="14" ry="6.5" fill="#20274f"/><path d="M45 3c3-4 8-6 13-6.5" stroke="#aab4ee" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  },
  librarian: {
    bg: [
      "#6b3d26",
      "#3a2018",
      `<g opacity=".45">${[
        "#c4574f",
        "#c9964a",
        "#5a9a62",
        "#6a62b8",
        "#3f8f95",
      ]
        .map(
          (c, n) =>
            `<path fill="${c}" d="${Array.from({ length: 32 }, (_, k) => k)
              .filter((k) => ((k % 8) * 2 + (k >> 3)) % 5 === n)
              .map((k) => {
                const h = 23 - (((k % 8) * 5 + (k >> 3) * 3) % 4) * 3;
                return `M${17 + (k % 8) * 16} ${43 + (k >> 3) * 34}v-${h}h13v${h}z`;
              })
              .join("")}"/>`,
        )
        .join(
          "",
        )}</g><path d="M0 43h160v5H0zM0 77h160v5H0zM0 111h160v5H0zM0 145h160v5H0z" fill="#a86a3e"/>`,
    ],
    o: `<g transform="translate(0 3)"><path d="M36 22L24 90M64 22l12 68" stroke="#8a93c4" stroke-width="5" stroke-linecap="round"/><path d="M30 18h9L17 99H7z" fill="#fff"/><path d="M61 18h9l23 81H83z" fill="#c9d2f5"/><path d="M27 36h46l2 7H25zM21 56h58l2 7H19zM15 77h70l2 7H13z" fill="#ff5a6e"/><path d="M50 36h23l2 7H50zM50 56h29l2 7H50zM50 77h35l2 7H50z" fill="#c93350"/><path d="M26 14h48v8H26z" fill="#ffd166"/><path d="M50 14h24v8H50z" fill="#e8a030"/></g><path d="M62 9h16" stroke="#7ddcff" stroke-width="4.5" stroke-linecap="round"/><g transform="translate(6 7) rotate(8 77 5)"><path d="M69-5h15v20H69z" fill="#3ddc97"/><path d="M69-5h4v20h-4z" fill="#bff7dc"/><path d="M75.5 0h6v8h-6z" fill="#fff"/></g>${cube("translate(50 1) scale(.85)")}<circle cx="42.5" cy="2" r="4.5" fill="#fff" stroke="#26315f" stroke-width="2.5"/><circle cx="57.5" cy="2" r="4.5" fill="#fff" stroke="#26315f" stroke-width="2.5"/><circle cx="44" cy="3" r="2" fill="#26315f"/><circle cx="59" cy="3" r="2" fill="#26315f"/>`,
  },
  settler: {
    bg: [
      "#1f8a78",
      "#a6e8b8",
      '<path d="M36 0h88v112H36z" fill="#0f5c52"/><path d="M42 0h76v112H42z" fill="#e58a4a"/><path d="M80 0h38v112H80z" fill="#c96f34"/><path d="M50 40h24v50H50zM86 40h24v50H86z" fill="#b05a28"/><circle cx="80" cy="34" r="5" fill="#ffe08a"/><circle cx="80" cy="34" r="2.5" fill="#5a2a18"/><path d="M0 110h160v66H0z" fill="#7a4a34"/><path d="M26 114h108l16 32H10z" fill="#ffd166"/><path d="M32 119h96l9 21H23z" fill="none" stroke="#e8892e" stroke-width="4"/>',
    ],
    o: `${pad("translate(3 13) scale(1.15)")}${[25, 75].map((x, i) => `<g transform="translate(${x} 79) rotate(${i ? -9 : 9})"><path d="M-15-9c0-22 30-22 30 0l4 17c0 22-38 22-38 0z" fill="#fff"/><path d="M0-25.5c8 0 15 5.5 15 16.5l4 17c0 11-9 16.5-19 16.5z" fill="#d5dbf5"/><path d="M-10-8c0-16 20-16 20 0v10h-20z" fill="#5a1c5c"/><path d="M-17-2c10-6 24-6 34 0l3 11c0 21-40 21-40 0z" fill="#ff5a8a"/><path d="M0-6.5c6 0 12 1.5 17 4.5l3 11c0 10.5-10 16-20 16z" fill="#d93a70"/><circle cy="4" r="7" fill="#ffe08a"/><path d="M0-3a7 7 0 0 1 0 14z" fill="#ffc02e"/></g>`).join("")}`,
  },
  sofa: {
    bg: [
      "#1f8a8a",
      "#7fd6b8",
      '<rect x="98" y="34" width="34" height="28" rx="2" fill="#fff" opacity=".35"/><path d="M98 62l12-14 8 8 6-5 8 11z" fill="#fff" opacity=".5"/>' +
        floor("#0e5560", "#167078"),
    ],
    o: `<path d="M18 84h8v10h-8zM74 84h8v10h-8z" fill="#5b3420"/><rect x="18" y="10" width="64" height="66" rx="20" fill="#ff7f6b"/><path d="M50 10h12a20 20 0 0 1 20 20v46H50z" fill="#dd5a55"/><circle cx="38" cy="26" r="2" fill="#b73f45"/><circle cx="62" cy="26" r="2" fill="#a5353f"/><rect x="22" y="64" width="56" height="22" rx="8" fill="#ff9a84"/>${pad("translate(20 34) scale(.75)")}<path d="M4 54c0-14 20-14 20 0v4c10 0 14 10 6 13v17H12c-6 0-8-4-8-9z" fill="#ff8f7a"/><path d="M96 54c0-14-20-14-20 0v4c-10 0-14 10-6 13v17h18c6 0 8-4 8-9z" fill="#c94a4c"/>`,
  },
  "desktop-app": {
    bg: [
      "#ffc861",
      "#ff8a4c",
      '<circle cx="80" cy="84" r="58" fill="#fff" opacity=".16"/><circle cx="80" cy="84" r="38" fill="#fff" opacity=".16"/>',
    ],
    o: `<circle cx="50" cy="20" r="13" fill="none" stroke="#eef1ff" stroke-width="6"/><path d="M42 30a13 13 0 0 0 18 0" fill="none" stroke="#b8c0e0" stroke-width="6"/><g transform="rotate(28 46 32)"><circle cx="46" cy="42" r="12" fill="#5b6cff"/><circle cx="46" cy="39" r="4" fill="#ffb05a"/><path d="M42 52h8v36h-8z" fill="#5b6cff"/><path d="M46 52h4v36h-4z" fill="#3a45c4"/><path d="M50 70h8v6h-8zM50 80h6v6h-6z" fill="#3a45c4"/></g><path d="M58 32l8 14" stroke="#26315f" stroke-width="4" stroke-linecap="round"/>${cube("translate(70 68) scale(1.250)")}`,
  },
} satisfies Record<string, Art>;
