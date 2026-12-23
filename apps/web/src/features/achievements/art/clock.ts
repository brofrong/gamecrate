import { cube, floor, pad, spark, stars } from "./kit";
import type { Art } from "./kit";

export const clock = {
  "night-shift": {
    bg: [
      "#1a1f63",
      "#4b3aa8",
      stars +
        '<circle cx="112" cy="58" r="25" fill="#ffe9a8"/><circle cx="104" cy="53" r="4" fill="#ecd083"/><path d="M8 138c40-10 90-6 144 4v10c-54-10-104-12-144-4z" fill="#3b2140"/><path d="M8 146c40-8 90-6 144 6v26H8z" fill="#140d33"/>',
    ],
    o: `<path d="M24 36L20 12l20 12zM76 36l4-24-20 12z" fill="#6d432b"/><path d="M22 42c0-26 56-26 56 0v24c0 20-14 28-28 28S22 86 22 66z" fill="#94603f"/><path d="M50 22c15 0 28 6 28 20v24c0 20-14 28-28 28z" fill="#7a4b30"/><path d="M34 74c0-18 32-18 32 0 0 10-7 16-16 16s-16-6-16-16z" fill="#efd3a6"/><path d="M41 72l4 4 4-4M51 72l4 4 4-4M46 80l4 4 4-4" stroke="#b98b58" stroke-width="2.500" fill="none" stroke-linecap="round"/><path d="M22 52c-7 10-6 24 4 32 3-10 3-22-4-32zM78 52c7 10 6 24-4 32-3-10-3-22 4-32z" fill="#58341f"/><circle cx="37" cy="44" r="13" fill="#ffd166"/><circle cx="63" cy="44" r="13" fill="#ffd166"/><circle cx="37" cy="44" r="8.500" fill="#160f2b"/><circle cx="63" cy="44" r="8.500" fill="#160f2b"/><circle cx="40" cy="41" r="3" fill="#fff"/><circle cx="66" cy="41" r="3" fill="#fff"/><path d="M50 48l5 6-5 8-5-8z" fill="#ff8a2e"/><path d="M16 46C14 4 86 4 84 46" stroke="#3cc2ff" stroke-width="5" fill="none"/><rect x="9" y="38" width="13" height="22" rx="6" fill="#3a6cff"/><rect x="78" y="38" width="13" height="22" rx="6" fill="#2846c4"/>`,
  },
  "early-bird": {
    bg: [
      "#36b3e0",
      "#fff0b0",
      '<path d="M80 176L-10 120v-40zM80 176L20 40h34zM80 176l26-136h34zM80 176l90-56v-40z" fill="#fff" opacity=".22"/><path d="M0 136c40-14 110-14 160 0v40H0z" fill="#6fc46a"/>',
    ],
    o: `<path d="M32 88l-9 11M68 88l9 11" stroke="#26315f" stroke-width="7" stroke-linecap="round"/><g transform="rotate(-44 50 70)"><path d="M37 40a13 13 0 0 1 26 0z" fill="#ffd166"/><path d="M42 34c1-3 3-4 6-5" stroke="#fff3c4" stroke-width="3" fill="none" stroke-linecap="round"/></g><path transform="rotate(44 50 70)" d="M37 40a13 13 0 0 1 26 0z" fill="#e39a1e"/><circle cx="50" cy="70" r="28" fill="#ff5a6e"/><path d="M50 42a28 28 0 0 1 0 56z" fill="#c93350"/><circle cx="50" cy="70" r="20" fill="#fffaf0"/><path d="M50 50a20 20 0 0 1 0 40z" fill="#ecdcbc"/><path d="M50 56v14l-6 9" stroke="#26315f" stroke-width="4.500" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M44 36v7M54 36v7" stroke="#e07a1e" stroke-width="3.500"/><path d="M28 20L4 24l2 9 28-3z" fill="#5c3a22"/><path d="M24 24C28 8 42 8 48 2c8-9 24-5 24 8 0 16-9 28-24 28-12 0-22-4-24-14z" fill="#a86d3c"/><path d="M72 10c0 16-9 28-24 28-5 0-10-1-14-3 16-1 24-12 26-23z" fill="#ffe9c4"/><path d="M26 23c8-11 22-10 27-2-3 10-16 13-27 2z" fill="#6d432b"/><path d="M52 0L40-6l6 10z" fill="#6d432b"/><path d="M69 3l17-3-14 10z" fill="#ffa62e"/><path d="M72 11l12 6-14-1z" fill="#e07a1e"/><circle cx="62" cy="6" r="3.200" fill="#160f2b"/><path d="M98 36V18l8 4" stroke="#26315f" stroke-width="3.500" fill="none" stroke-linejoin="round"/><ellipse cx="94.500" cy="36" rx="5" ry="4" fill="#26315f"/>`,
  },
  sunrise: {
    bg: [
      "#4a2f9e",
      "#ff7a6a",
      '<path d="M20 74h34a7 7 0 0 0 0-12h-4c-3-8-16-8-19 0H20zM150 90h-30a6 6 0 0 1 0-11h3c3-7 14-7 17 0h10z" fill="#fff" opacity=".3"/>' +
        floor("#4a1f5c", "#6b2f78"),
    ],
    o: `<g fill="#ff9f2e">${[-78, -52, -26, 0, 26, 52, 78].map((a) => `<path transform="rotate(${a} 50 42)" d="M43 11L50-6l7 17z"/>`).join("")}</g><circle cx="50" cy="42" r="28" fill="#ffd93d"/><path d="M50 14a28 28 0 0 1 28 28H50z" fill="#ffbe2e"/><path d="M34 31c2-5 9-5 11 0M55 31c2-5 9-5 11 0" stroke="#7a3d12" stroke-width="3.500" fill="none" stroke-linecap="round"/><path d="M29 38h7M64 38h7" stroke="#ff7a5a" stroke-width="4.500" stroke-linecap="round"/><path d="M42 84h16l4 12H38z" fill="#1c2450"/><path d="M30 93h40v5H30z" fill="#2b3570"/><rect x="2" y="42" width="96" height="46" rx="6" fill="#3b4a8a"/><path d="M50 42h42a6 6 0 0 1 6 6v34a6 6 0 0 1-6 6H50z" fill="#2b3570"/><path d="M8 48h84v34H8z" fill="#141a4a"/><path d="M8 82V72h12v-6h12v6h10v4h14v-8h12v-7h12v7h12v14z" fill="#3ddc97"/><path d="M56 82V68h12v-7h12v7h12v14z" fill="#249a78"/><path d="M14 52h16L14 68z" fill="#fff" opacity=".18"/><g fill="#ffd93d"><rect x="20" y="37" width="7" height="11" rx="3.500"/><rect x="28" y="37" width="7" height="11" rx="3.500"/><rect x="65" y="37" width="7" height="11" rx="3.500"/><rect x="73" y="37" width="7" height="11" rx="3.500"/></g>`,
  },
  lunch: {
    bg: [
      "#1c9a8c",
      "#b4efb0",
      '<path d="M0 124h160v52H0z" fill="#fff"/><path d="M20 124h20v14H20zM60 124h20v14H60zM100 124h20v14h-20zM140 124h20v14h-20zM40 138h20v14H40zM80 138h20v14H80zM120 138h20v14h-20zM60 152h20v14H60zM100 152h20v14h-20z" fill="#ff8a8a"/>',
    ],
    o: `<path d="M30 12V6c0-8 4-12 12-12h16c8 0 12 4 12 12v6" stroke="#8a2014" stroke-width="7" fill="none"/><path d="M20 10h60c5 0 8 3 8 8l4 46H8l4-46c0-5 3-8 8-8z" fill="#e8452e"/><path d="M50 10h30c5 0 8 3 8 8l4 46H50z" fill="#b8301f"/><path d="M22 17h56c2 0 3 1 3 3l4 42H15l4-42c0-2 1-3 3-3z" fill="#ffd9a8"/><path d="M50 17h28c2 0 3 1 3 3l4 42H50z" fill="#f0b884"/><g transform="rotate(18 80 60)"><rect x="66" y="4" width="25" height="66" rx="12.500" fill="#5cb83a"/><path d="M79 4a12 12 0 0 1 12 12v42a12 12 0 0 1-12 12z" fill="#3d8c2c"/><g fill="#a5e06a"><circle cx="71" cy="37" r="2"/><circle cx="79" cy="44" r="2"/><circle cx="86" cy="36" r="2"/><circle cx="73" cy="11" r="2"/><circle cx="85" cy="10" r="2"/></g><circle cx="73" cy="21" r="5" fill="#fff"/><circle cx="84" cy="21" r="5" fill="#fff"/><circle cx="72" cy="22" r="2.500" fill="#160f2b"/><circle cx="83" cy="22" r="2.500" fill="#160f2b"/><path d="M74 30c2 4 7 4 9 0" stroke="#1f4d1a" stroke-width="3" fill="none" stroke-linecap="round"/></g>${pad("translate(-7 30) rotate(-14) scale(.84)")}<path d="M4 62c4-7 10-7 14 0 4-7 10-7 14 0 4-7 10-7 14 0 4-7 10-7 14 0 4-7 10-7 14 0 4-7 10-7 14 0 3-5 6-5 8 0v8H4z" fill="#8fe05a"/><path d="M0 66h100l-5 26c-1 4-3 6-7 6H12c-4 0-6-2-7-6z" fill="#ff6a4a"/><path d="M50 66h50l-5 26c-1 4-3 6-7 6H50z" fill="#d8452e"/><path d="M0 66h100l-1 6H1z" fill="#ffb09a"/><rect x="38" y="63" width="24" height="17" rx="4" fill="#ffd166"/><path d="M50 63h8a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-8z" fill="#e39a1e"/>`,
  },
  cinderella: {
    bg: [
      "#1a1a5e",
      "#6a4bc8",
      stars +
        '<circle cx="80" cy="66" r="42" fill="#ffe9b0"/><circle cx="80" cy="66" r="36" fill="#fffaf0"/><path d="M80 66V36M80 66l-3-22" stroke="#26315f" stroke-width="4" stroke-linecap="round"/><path d="M0 140h50v-8h50v-8h60v52H0z" fill="#2a1f70"/>',
    ],
    o: `<path d="M10 82c10-2 20-8 30-22C52 42 68 34 84 24c8 8 10 18 6 26l-2 42h-7l-5-34C62 62 56 82 40 90H14c-6 0-8-6-4-8z" fill="#9fe6ff"/><path d="M84 24c8 8 10 18 6 26l-2 42h-7l-5-34c4-10 8-22 8-34z" fill="#5fb8ec"/><path d="M40 60C52 42 68 34 84 24c-4 14-20 16-30 28-5 6-10 12-14 8z" fill="#d8f6ff"/><path d="M14 90h26c16-8 22-28 36-32" stroke="#fff" stroke-width="3" fill="none"/>${spark(30, 58, 1.4)}${spark(66, 38, 1)}${spark(92, 20, 1.2)}`,
  },
  leet: {
    bg: [
      "#0c3b3a",
      "#1fae7a",
      '<g fill="#7dffb8" opacity=".25" font-family="monospace" font-size="14"><text x="24" y="60">0110</text><text x="98" y="46">1001</text><text x="28" y="150">1101</text><text x="96" y="146">0011</text></g>',
    ],
    o: `<path d="M22 84h12l-4 10H18zM78 84H66l4 10h12z" fill="#12182f"/><rect x="4" y="30" width="92" height="56" rx="12" fill="#3b4a8a"/><path d="M50 30h34a12 12 0 0 1 12 12v32a12 12 0 0 1-12 12H50z" fill="#2b3570"/><rect x="12" y="46" width="76" height="32" rx="6" fill="#08130f"/><text x="50" y="72" text-anchor="middle" font-size="27" font-weight="700" fill="#54ff9f" font-family="ui-monospace,Menlo,monospace" textLength="68">13:37</text><path d="M8 24h84l-2 6H10z" fill="#0b0d18"/><path d="M12 26h32v8c0 12-28 12-32 0zM56 26h32v8c-4 12-32 12-32 0z" fill="#0b0d18"/><path d="M18 29h8l-6 7zM62 29h8l-6 7z" fill="#fff" opacity=".6"/>`,
  },
  friday: {
    bg: [
      "#e8386e",
      "#ffb84d",
      '<path d="M10 132V84h18V70h16v26h14V60h20v40h16V76h18v18h14V64h18v68z" fill="#a82a6e" opacity=".55"/><g fill="#ffe08a"><path d="M33 78h5v5h-5zM101 84h5v5h-5zM131 74h5v5h-5z"/></g>' +
        floor("#5a1f5c", "#7a2f70"),
    ],
    o: `${pad("translate(-2 41) scale(1.270)")}<g transform="rotate(11 50 40)"><path d="M46 30C24 20 14 6 26-2 38-9 62-9 74-2 84 6 74 19 56 30" fill="none" stroke="#1c3fa8" stroke-width="10"/><path d="M26-2C14 6 24 20 47 31" fill="none" stroke="#3a6cff" stroke-width="10"/><path d="M55 40l18 22-9 9-16-28z" fill="#1c3fa8"/><path d="M45 42h12l12 40-17 18-19-17z" fill="#3a6cff"/><path d="M51 42h6l12 40-17 18z" fill="#2446b8"/><path d="M42 53l18-2 2.500 8L39.500 62zM36.500 73l29.500-4 2.500 9-34.500 5z" fill="#ffd166"/><path d="M51 52l9-1 2.500 8-11.500 1.400zM51 71l15-2 2.500 9L51 80.500z" fill="#e8a82e"/><path d="M37 26c8 4 19 4 27 0l-6 19H43z" fill="#6a94ff"/><path d="M51 29c5 0 9-1 13-3l-6 19h-7z" fill="#3a62dc"/></g>`,
  },
  monday: {
    bg: [
      "#2aa8f0",
      "#c4f2ff",
      '<circle cx="124" cy="56" r="15" fill="#ffe27a"/><path d="M0 108h160v30H0z" fill="#1f86d0"/><path d="M0 108h160v5H0z" fill="#5fc0f5"/><path d="M0 128c50-10 110-6 160 2v46H0z" fill="#ffdf9a"/><path d="M0 142c50-8 110-4 160 2v32H0z" fill="#f0c478"/>',
    ],
    o: `<path d="M26 46L12 97M56 78L46 97M90 76l8 21" stroke="#8a4b22" stroke-width="5.500" stroke-linecap="round"/><path d="M12 18l34 60 56-4" stroke="#fff" stroke-width="9" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="M12 18l34 60 56-4" stroke="#ff5a6e" stroke-width="9" fill="none" stroke-linejoin="round" stroke-dasharray="8 8"/><path d="M58 66l38 1" stroke="#1a2248" stroke-width="6" stroke-linecap="round"/><path d="M72 58l14-9 12 17" stroke="#3b4a8a" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="M92 58h6c4 2 5 9 3 13h-9z" fill="#ff8a2e"/><g transform="rotate(-29 50 74)"><rect x="54" y="12" width="46" height="58" rx="5" fill="#fff"/><path d="M77 12h18a5 5 0 0 1 5 5v48a5 5 0 0 1-5 5H77z" fill="#d5dcfa"/><path d="M59 12h36a5 5 0 0 1 5 5v8H54v-8a5 5 0 0 1 5-5z" fill="#ff5a6e"/><path d="M65 7v10M89 7v10" stroke="#26315f" stroke-width="4" stroke-linecap="round"/><path d="M56 32h42v5c-1 9-17 9-18-1h-5c-1 10-17 10-18 1z" fill="#160f2b"/><path d="M62 35h7l-5 5zM84 35h7l-5 5z" fill="#fff" opacity=".6"/><path d="M69 49c4 5 12 5 16 0" stroke="#26315f" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M61 58h7v6h-7zM74 58h7v6h-7zM87 58h7v6h-7z" fill="#8fa2e0"/></g>`,
  },
  weekend: {
    bg: [
      "#ffb52e",
      "#ffe9a8",
      '<g fill="#fff" opacity=".35"><path d="M34 0h12v130H34zM74 0h12v130H74zM114 0h12v130h-12z"/></g>' +
        floor("#b8602e", "#d98544"),
    ],
    o: `<path d="M6 88h10v10H8zM84 88h10l-2 10h-8z" fill="#5c2f14"/><path d="M83 42L78 10h29l-5 32z" fill="#fff"/><path d="M99 10h8l-5 32h-6z" fill="#ff5a6e"/><path d="M85 10h7l1 32h-6z" fill="#ff5a6e"/><g fill="#fff3b0"><circle cx="82" cy="8" r="6"/><circle cx="102" cy="10" r="5"/><circle cx="92" cy="3" r="8"/></g><rect x="2" y="12" width="78" height="62" rx="13" fill="#5f95ff"/><path d="M48 12h19a13 13 0 0 1 13 13v49H48z" fill="#4579ee"/><path d="M4 74h92v18H4z" fill="#3a6cff"/><path d="M50 74h46v18H50z" fill="#2446b8"/><rect x="6" y="60" width="88" height="19" rx="6" fill="#86b0ff"/><path d="M50 60h38a6 6 0 0 1 6 6v7a6 6 0 0 1-6 6H50z" fill="#6494f5"/><g transform="translate(3 2)"><path fill="#b8d2ff" d="M48 15a13 13 0 0 1 8 23c12 1 19 8 19 24l4 17H54l-6-10-6 10H17l4-17c0-16 7-23 19-24a13 13 0 0 1 8-23z"/></g><path fill="#1f43a8" d="M48 15a13 13 0 0 1 8 23c12 1 19 8 19 24l4 17H54l-6-10-6 10H17l4-17c0-16 7-23 19-24a13 13 0 0 1 8-23z"/><g transform="translate(6.500 6.500) scale(.9)"><path fill="#3563d6" d="M48 15a13 13 0 0 1 8 23c12 1 19 8 19 24l4 17H54l-6-10-6 10H17l4-17c0-16 7-23 19-24a13 13 0 0 1 8-23z"/></g><path d="M31 30c0-23 34-23 34 0" stroke="#1f43a8" stroke-width="4.500" fill="none"/><rect x="28" y="24" width="8" height="15" rx="3" fill="#1f43a8"/><rect x="60" y="24" width="8" height="15" rx="3" fill="#1f43a8"/><rect x="-9" y="40" width="19" height="52" rx="9" fill="#7aa8ff"/><rect x="88" y="40" width="19" height="52" rx="9" fill="#2446b8"/><path d="M-4 52c0-4 2-6 5-6" stroke="#d0e0ff" stroke-width="3" fill="none" stroke-linecap="round"/>`,
  },
  "seven-days": {
    bg: [
      "#2b1a78",
      "#9a5bff",
      '<path d="M80 30L-10 130v46h180v-46z" fill="#fff" opacity=".08"/>' +
        floor("#1c1058", "#3a2390"),
    ],
    o: `${(
      [
        ["#ff9aa8", "#ff5a6e", "#c93350", 4, 28, 0.48],
        ["#ffc48a", "#ff8a2e", "#c9601a", 18, 14, 0.56],
        ["#c8f58a", "#7fd03a", "#4f9a22", 38, 6, 0.64],
        ["#a0f5d0", "#3ddc97", "#1f9a68", 62, 9, 0.74],
        ["#a8ecff", "#3cc2ff", "#1f86c4", 85, 26, 0.86],
        ["#a8b8ff", "#5b6cff", "#3a3fc4", 90, 62, 1],
      ] as const
    )
      .map(([a, b, c, x, y, s]) =>
        cube(`translate(${x} ${y}) scale(${s})`, a, b, c),
      )
      .join(
        "",
      )}${cube("translate(39 62) scale(1.700)", "#fff0b0", "#ffc83d", "#d98a12")}<g transform="matrix(1 .5 0 1 23.500 69)"><circle cx="-7" cy="-3" r="3.500" fill="#5c2f14"/><circle cx="7" cy="-3" r="3.500" fill="#5c2f14"/><path d="M-6 5c2 6 10 6 12 0" stroke="#5c2f14" stroke-width="3" fill="none" stroke-linecap="round"/></g>${spark(66, 40, 1.3)}`,
  },
  "busy-month": {
    bg: [
      "#0c7f8a",
      "#7af0c8",
      '<path d="M10 150l150-80v106H10z" fill="#fff" opacity=".12"/>',
    ],
    o: `<rect x="4" y="6" width="88" height="90" rx="8" fill="#fff"/><path d="M48 6h36a8 8 0 0 1 8 8v74a8 8 0 0 1-8 8H48z" fill="#e3e8fc"/><path d="M12 6h72a8 8 0 0 1 8 8v13H4V14a8 8 0 0 1 8-8z" fill="#5b4be0"/><path d="M48 6h36a8 8 0 0 1 8 8v13H48z" fill="#4231b0"/><path d="M24-1v15M48-1v15M72-1v15" stroke="#26315f" stroke-width="6" stroke-linecap="round"/>${Object.entries(
      { ".": "#c4cef2", r: "#ff3d5a", d: "#c02048", w: "#ffd0d8" },
    )
      .map(
        ([k, c]) =>
          `<path fill="${c}" d="${[".rr.rd.", "rwrrrrd", "rrrrrrd", ".rrrrd.", "..rrd..", "...d..."].map((r, y) => [...r].map((q, x) => (q !== k ? "" : k === "." ? `M${11.5 + x * 11} ${34.5 + y * 10}h6v5h-6z` : `M${9 + x * 11} ${32 + y * 10}h10.500v9.500h-10.500z`)).join("")).join("")}"/>`,
      )
      .join(
        "",
      )}<g transform="rotate(-42 78 88)"><path d="M88 83h28a5 5 0 0 1 0 10H88z" fill="#ffb52e"/><path d="M88 88h33a5 5 0 0 1-5 5H88z" fill="#e07a1e"/><path d="M80 81h10v14H80z" fill="#8a95c8"/><path d="M80 80c-8 0-10 6-18 8 6 6 12 8 18 8z" fill="#ff3d5a"/></g>`,
  },
  anniversary: {
    bg: [
      "#2456e8",
      "#9ad0ff",
      '<g><path d="M40 44l7 4-5 6zM112 40l8 2-5 7zM30 84l8-2-2 8zM128 82l6 5-8 3z" fill="#ffd166"/><path d="M62 34l6 5-7 3zM122 60l7-3 0 8zM32 62l7 4-7 4z" fill="#ff7ab0"/></g>' +
        floor("#1c3a9e", "#3a6cff"),
    ],
    o: `<ellipse cx="50" cy="80" rx="50" ry="18" fill="#f3f4ff"/><path d="M50 98a50 18 0 0 0 50-18H50z" fill="#c4cdf5"/><path d="M16 42l34 17v36L16 78z" fill="#ffe6bf"/><path d="M84 42L50 59v36l34-17z" fill="#d9a878"/><path d="M16 60l34 17v7L16 67z" fill="#ff5a7e"/><path d="M84 60L50 77v7l34-17z" fill="#c93360"/><path d="M50 25l34 17-34 17-34-17z" fill="#ffc4dc"/><path d="M16 42l34 17v10c-2 5-7 3-7-3-1-4-5-4-5-1 0 6-8 4-8-3 0-4-4-5-5-2-1 5-8 3-9-3z" fill="#ff8ab8"/><path d="M84 42L50 59v10c2 5 7 3 7-3 1-4 5-4 5-1 0 6 8 4 8-3 0-4 4-5 5-2 1 5 8 3 9-3z" fill="#e0578f"/><path d="M45 14h10v28c-3 2-7 2-10 0z" fill="#fff"/><path d="M50 14h5v28c-1 1-3 1.500-5 1.500z" fill="#cfd8ff"/><path d="M45 22l10-5v6l-10 5zM45 33l10-5v6l-10 5z" fill="#3cc2ff"/><path d="M50-14c8 9 10 14 8 20-2 7-14 7-16 0-2-6 2-10 8-20z" fill="#ff9f2e"/><path d="M50-3c4 5 5 7 4 10-1 4-7 4-8 0-1-3 1-5 4-10z" fill="#fff0a0"/>`,
  },
  "friday-13": {
    bg: [
      "#5a1f6e",
      "#ff8a4c",
      '<circle cx="86" cy="74" r="44" fill="#ffd98a"/><circle cx="104" cy="58" r="6" fill="#f0c06a"/><circle cx="70" cy="50" r="4" fill="#f0c06a"/><path d="M0 134h160v42H0z" fill="#2b1140"/>',
    ],
    o: `<path d="M80 52c18 4 18-20 8-30" stroke="#17121f" stroke-width="7" fill="none" stroke-linecap="round"/><path d="M26 44c8-6 50-8 58 6 4 10 2 28 2 34h-8l-4-20c-10 4-22 4-32 2l-2 18h-8l-1-20-5 20h-8c2-14 2-30 8-40z" fill="#17121f"/><path d="M8 20l8 8c4-2 8-2 12 0l8-8v20c0 18-28 18-28 0z" fill="#241c30"/><path d="M11 26l4 5-4 3zM33 26l-4 5 4 3z" fill="#ff8fa8"/><ellipse cx="17" cy="38" rx="3.600" ry="4.400" fill="#ffe04a"/><ellipse cx="28" cy="38" rx="3.600" ry="4.400" fill="#ffe04a"/><path d="M17 35v6M28 35v6" stroke="#17121f" stroke-width="1.800"/><path d="M0 84h100l6 14H-6z" fill="#dfe6ff"/><path d="M50 84h50l6 14H50z" fill="#b3bfec"/><g fill="#5a6cb8">${[4, 18, 32, 46, 60, 74, 88].map((x) => `<rect x="${x}" y="87" width="10" height="7" rx="2"/>`).join("")}</g>`,
  },
  "leap-day": {
    bg: [
      "#2f9a5c",
      "#d4f58a",
      '<path d="M0 142c50-12 110-12 160 0v34H0z" fill="#247a4a"/><path d="M106 62v16M122 58v22M134 78v12" stroke="#fff" stroke-width="4.500" stroke-linecap="round" opacity=".7"/>',
    ],
    o: `<g transform="rotate(-8 40 40)"><rect x="4" y="0" width="68" height="72" rx="7" fill="#fff"/><path d="M38 0h27a7 7 0 0 1 7 7v58a7 7 0 0 1-7 7H38z" fill="#d5dcfa"/><path d="M11 0h54a7 7 0 0 1 7 7v12H4V7a7 7 0 0 1 7-7z" fill="#ff5a6e"/><path d="M38 0h27a7 7 0 0 1 7 7v12H38z" fill="#c93350"/><path d="M21-7v14M55-7v14" stroke="#26315f" stroke-width="6" stroke-linecap="round"/><path d="M10 26h12v10H10zM26 26h12v10H26zM42 26h12v10H42zM58 26h9v10h-9zM10 41h12v10H10zM26 41h12v10H26zM10 56h12v10H10z" fill="#8fa2e0"/></g><g transform="translate(-4 0) rotate(12 76 70)"><path d="M54 62L42 52M96 62l11-13" stroke="#26315f" stroke-width="5" stroke-linecap="round"/><path d="M66 88l-7 11M85 88l8 10" stroke="#26315f" stroke-width="5" stroke-linecap="round"/><path d="M50 42h50v50H50z" fill="#fff6d8"/><path d="M75 42h25v50H75z" fill="#f0dca8"/><path d="M50 42h50v7H50z" fill="#ffa62e"/><text x="75" y="70" text-anchor="middle" font-size="23" font-weight="800" fill="#c93350" font-family="Inter,sans-serif">29</text><circle cx="66" cy="77" r="3" fill="#26315f"/><circle cx="84" cy="77" r="3" fill="#26315f"/><ellipse cx="75" cy="82" rx="4" ry="5" fill="#26315f"/></g>`,
  },
  "four-seasons": {
    bg: [
      "#1f2f8a",
      "#7a9af0",
      '<path d="M0 132c30-8 56-10 80-10v54H0z" fill="#f3f6ff"/><path d="M160 132c-30-8-56-10-80-10v54h80z" fill="#c9762e"/>',
    ],
    o: `<path d="M40 98c5-10 5-22 4-36h12c-1 14-1 26 5 36z" fill="#8a5230"/><path d="M50 62h6c-1 14-1 26 5 36H50z" fill="#6b3b20"/><path d="M50 41V-10C38-14 26-8 25 0 10 0 0 12 6 24c-8 4-10 10-8 17z" fill="#ff9ac4"/><path d="M49 41V-10c12-4 25 2 26 10 15 0 25 12 19 24 8 4 10 10 8 17z" fill="#4fc45a"/><path d="M50 40H-2c-4 12 6 24 18 22 6 10 22 12 34 6z" fill="#e8efff"/><path d="M49 40h53c4 12-6 24-18 22-6 10-22 12-35 6z" fill="#ff8a2e"/><path d="M50 64V20M50 50L24 32M50 50l26-18M50 62L26 52M50 62l24-10" stroke="#6b3b20" stroke-width="5" stroke-linecap="round"/><g fill="#fff"><circle cx="22" cy="12" r="4"/><circle cx="38" cy="4" r="4"/><circle cx="12" cy="29" r="4"/><circle cx="38" cy="22" r="4"/></g><g fill="#ff3d5a"><circle cx="64" cy="8" r="4.500"/><circle cx="82" cy="14" r="4.500"/><circle cx="90" cy="30" r="4.500"/></g><path d="M86 46l6 4-6 4-6-4zM64 60l6 3-6 4-6-4zM88 76l7 3-6 5-6-3z" fill="#ffd166"/><path d="M10 60v10M22 63v13M34 68v10" stroke="#a8c6ff" stroke-width="4" stroke-linecap="round"/>`,
  },
} satisfies Record<string, Art>;
