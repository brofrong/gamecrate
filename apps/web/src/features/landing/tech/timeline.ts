// Сцена — функция от прокрутки: любой кадр получается из одного `p`, поэтому прокрутка назад
// проигрывает её в обратную сторону без отдельного кода.

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/** Плавный переход 0 → 1 на отрезке [from, to]. */
export const smooth = (from: number, to: number, v: number) => {
  const k = clamp01((v - from) / (to - from));
  return k * k * (3 - 2 * k);
};

export type ScenePhase = {
  /** Видимость видеокарты. */
  card: number;
  /** Пиксели собираются в кадр. */
  assemble: number;
  /** Кадр рассыпается на пакеты. */
  scatter: number;
  /** Видимость линий сети. */
  network: number;
  /** Пакеты собираются в экран ноутбука. */
  gather: number;
  /** Кадр растёт до размера экрана ноутбука. */
  grow: number;
  /** Видимость корпуса ноутбука. */
  laptop: number;
  /** Ноутбук едет из центра на своё место. */
  dock: number;
  /** Сервер выезжает слева. */
  server: number;
  /** Видимость клавиш, подписей и строки HUD. */
  controls: number;
  /** Видимость пояснения, которое сменяется подсказкой «Нажми клавишу» вместе с `controls`. */
  note: number;
  /** Сцена принимает нажатия. */
  live: boolean;
  /** Видимость трёх сменяющихся надписей. */
  captions: readonly [number, number, number];
  /** Заполнение трёх делений индикатора. */
  steps: readonly [number, number, number];
};

const span = (from: number, to: number, p: number) =>
  clamp01((p - from) / (to - from));

export const scenePhase = (p: number): ScenePhase => {
  const controls = smooth(0.83, 0.89, p);
  return {
    card: 1 - smooth(0.15, 0.31, p),
    assemble: smooth(0.03, 0.21, p),
    scatter: smooth(0.28, 0.42, p),
    network: smooth(0.31, 0.4, p) * (1 - smooth(0.54, 0.66, p)),
    gather: smooth(0.5, 0.68, p),
    grow: smooth(0.5, 0.66, p),
    laptop: smooth(0.54, 0.67, p),
    dock: smooth(0.72, 0.84, p),
    server: smooth(0.76, 0.86, p),
    controls,
    note: 1 - smooth(0.77, 0.83, p),
    live: controls > 0.9,
    captions: [
      1 - smooth(0.26, 0.31, p),
      smooth(0.31, 0.36, p) * (1 - smooth(0.52, 0.57, p)),
      smooth(0.57, 0.63, p),
    ],
    steps: [span(0, 0.31, p), span(0.31, 0.57, p), span(0.57, 0.89, p)],
  };
};

/** Прокрутка дорожки 0..1: `trackTop` — верх дорожки относительно окна. */
export const trackProgress = (
  trackTop: number,
  trackHeight: number,
  stageHeight: number,
): number => {
  const travel = trackHeight - stageHeight;
  return travel > 0 ? clamp01(-trackTop / travel) : 1;
};
