// Полёт кадров и нажатий. Время приходит снаружи, снимок кадра — параметр `T`: логика не
// знает ни про canvas, ни про видео.

export const SCENE_KEYS = ["W", "A", "S", "D"] as const;
export type SceneKey = (typeof SCENE_KEYS)[number];

export type FlyingFrame<T> = {
  u: number;
  image: T;
  /** Кадр — ответ на это нажатие. */
  key: SceneKey | undefined;
};
export type FlyingKey = { u: number; key: SceneKey };

export type Flow<T> = {
  frames: FlyingFrame<T>[];
  chips: FlyingKey[];
  /** Нажатия, которые дошли до сервера и ждут своего кадра. */
  answers: SceneKey[];
  /** Вспышка сервера 0..1. */
  heat: number;
  /** Вспышка рамки ноутбука 0..1. */
  flash: number;
  untilFrame: number;
  lastPress: number;
  nextAuto: number;
  autoIndex: number;
};

/** Больше букв одновременно на пути не нужно: лишние нажатия пропускаем. */
export const MAX_CHIPS = 8;
/** Пауза без нажатий, после которой сцена нажимает сама, мс. */
export const IDLE_MS = 3500;
const AUTO_EVERY_MS = 1900;
const AUTO_KEYS: ReadonlyArray<SceneKey> = ["W", "W", "D", "A", "S"];
const FRAME_EVERY_S = 0.38;
const FRAME_FLIGHT_S = 2.5;
const ANSWER_FLIGHT_S = 1.7;
const KEY_FLIGHT_S = 1.05;
/** После возврата на вкладку приходит `dt` в минуты — сцена продолжает, а не догоняет. */
const MAX_STEP_S = 0.05;

export const createFlow = <T>(): Flow<T> => ({
  frames: [],
  chips: [],
  answers: [],
  heat: 0,
  flash: 0,
  untilFrame: 0,
  lastPress: -Infinity,
  nextAuto: 0,
  autoIndex: 0,
});

/** `false` — на пути уже слишком много букв. `now` — только у нажатий человека. */
export const pressKey = <T>(
  flow: Flow<T>,
  key: SceneKey,
  now?: number,
): boolean => {
  if (now !== undefined) flow.lastPress = now;
  if (flow.chips.length + flow.answers.length >= MAX_CHIPS) return false;
  flow.chips.push({ u: 0, key });
  return true;
};

export const stepFlow = <T>(
  flow: Flow<T>,
  dt: number,
  now: number,
  io: {
    live: boolean;
    snapshot: () => T;
    /** Снимок больше не нужен. */
    release: (image: T) => void;
    onAutoPress?: (key: SceneKey) => void;
  },
): void => {
  if (!io.live) {
    for (const f of flow.frames) io.release(f.image);
    flow.frames = [];
    flow.chips = [];
    flow.answers = [];
    flow.heat = 0;
    flow.flash = 0;
    return;
  }
  const step = Math.min(MAX_STEP_S, Math.max(0, dt));
  flow.heat = Math.max(0, flow.heat - step * 1.6);
  flow.flash = Math.max(0, flow.flash - step * 2);

  if (now - flow.lastPress > IDLE_MS && now >= flow.nextAuto) {
    const key = AUTO_KEYS[flow.autoIndex++ % AUTO_KEYS.length] as SceneKey;
    if (pressKey(flow, key)) io.onAutoPress?.(key);
    flow.nextAuto = now + AUTO_EVERY_MS;
  }

  flow.chips = flow.chips.filter((c) => {
    c.u += step / KEY_FLIGHT_S;
    if (c.u < 1) return true;
    flow.heat = 1;
    flow.answers.push(c.key);
    return false;
  });

  flow.untilFrame -= step;
  if (flow.untilFrame <= 0 || flow.answers.length > 0) {
    flow.frames.push({ u: 0, image: io.snapshot(), key: flow.answers.shift() });
    flow.untilFrame = FRAME_EVERY_S;
  }

  flow.frames = flow.frames.filter((f) => {
    f.u += step / (f.key ? ANSWER_FLIGHT_S : FRAME_FLIGHT_S);
    if (f.u < 1) return true;
    if (f.key) flow.flash = 1;
    io.release(f.image);
    return false;
  });
};

/** Неподвижная сцена (reduced motion): кадры расставлены по пути и не летят. */
export const stillFlow = <T>(snapshot: () => T): Flow<T> => ({
  ...createFlow<T>(),
  frames: [0.75, 0.6, 0.45, 0.3, 0.15].map((u) => ({
    u,
    image: snapshot(),
    key: undefined,
  })),
});
