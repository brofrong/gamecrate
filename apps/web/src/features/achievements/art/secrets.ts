import { floor, stars } from "./kit";
import type { Art } from "./kit";

/** Отражение кота: сидит мордой к зрителю, ноль — середина пола под ним. */
const mirrorCat = (t: string) =>
  `<g transform="${t}"><path d="M-11 0c-5-14-1-24 5-28H6c6 4 10 14 5 28z" fill="#17121f"/><path d="M-13-35l-1-15 10 6h8l10-6-1 15c0 14-26 14-26 0z" fill="#241c30"/><ellipse cx="-6" cy="-35" rx="3.600" ry="4" fill="#ffe04a"/><ellipse cx="6" cy="-35" rx="3.600" ry="4" fill="#ffe04a"/><path d="M-6-38v6M6-38v6" stroke="#17121f" stroke-width="2"/></g>`;

export const secrets = {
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
} satisfies Record<string, Art>;
