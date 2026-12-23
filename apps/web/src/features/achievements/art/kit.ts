// Рисунок ачивки. Сцена — координаты 160×176, предмет — 100×100; из них `Badge` собирает и
// цветной значок, и закрытый силуэт. `id` внутри рисунков нельзя: на странице их сотня.
export type Art = {
  /** Верх и низ градиента, детали сцены. */
  readonly bg: readonly [top: string, bottom: string, scene: string];
  readonly o: string;
};

/** Геймпад 82×48; `t` — transform, `a`/`b` — светлая и тёмная половина. */
export const pad = (t: string, a = "#f3f4ff", b = "#bcc6f2") =>
  `<g transform="${t}"><path d="M20 8h40c15 0 20 12 22 28 2 13-13 15-19 5l-4-6H21l-4 6c-6 10-21 8-19-5C0 20 5 8 20 8z" fill="${a}"/><path d="M40 8h20c15 0 20 12 22 28 2 13-13 15-19 5l-4-6H40z" fill="${b}"/><path d="M18 15h6v5h5v6h-5v5h-6v-5h-5v-6h5z" fill="#2b3570"/><circle cx="56" cy="23" r="3.600" fill="#ff5a6e"/><circle cx="66" cy="23" r="3.600" fill="#3cc2ff"/><circle cx="61" cy="17" r="3.600" fill="#ffd166"/><circle cx="61" cy="29" r="3.600" fill="#3ddc97"/></g>`;

/** Куб-кубик с центром в нуле, 36×40. */
export const cube = (t: string, a = "#7ddcff", b = "#3a8bff", c = "#5535e6") =>
  `<g transform="${t}"><path d="M0-20l18 9L0-2l-18-9z" fill="${a}"/><path d="M-18-11L0-2v20L-18 9z" fill="${b}"/><path d="M18-11L0-2v20L18 9z" fill="${c}"/></g>`;

/** Блик. */
export const spark = (x: number, y: number, s: number, c = "#fff") =>
  `<path transform="translate(${x} ${y}) scale(${s})" d="M0-6L1.500-1.500 6 0 1.500 1.500 0 6-1.500 1.500-6 0-1.500-1.500z" fill="${c}"/>`;

/** Звёзды сцены. */
export const stars =
  '<g fill="#fff"><circle cx="38" cy="62" r="1.800"/><circle cx="62" cy="36" r="1.500"/><circle cx="92" cy="30" r="2"/><circle cx="30" cy="92" r="1.500"/><circle cx="132" cy="92" r="1.800"/></g>';

/** Пол сцены: основной цвет и светлая кромка. */
export const floor = (c: string, d: string) =>
  `<path d="M0 128h160v48H0z" fill="${c}"/><path d="M0 128h160v5H0z" fill="${d}"/>`;
