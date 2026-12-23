// Чистые данные: таймеры по этому расписанию ставит компонент.

/** 0 — телефон с QR, 1 — комната с обложками, 2 — игра на весь блок. */
export type DemoPhase = 0 | 1 | 2;

export const PHASE_DURATION_MS: Readonly<Record<DemoPhase, number>> = {
  0: 3400,
  1: 4800,
  2: 8200,
};

/** Пауза между выбором обложки посетителем и запуском: успеть увидеть «Играть». */
export const CHOSEN_DELAY_MS = 450;

/** `playing` приходит не по расписанию, а когда пошло видео. */
export type DemoCue = "linked" | "aim" | "pick" | "playing";

export const PHASE_CUES: Readonly<
  Record<DemoPhase, ReadonlyArray<{ at: number; cue: DemoCue }>>
> = {
  0: [{ at: 1900, cue: "linked" }],
  1: [
    { at: 900, cue: "aim" },
    { at: 3300, cue: "pick" },
  ],
  2: [],
};

/** Финальный кадр фазы — для reduced motion и статичного показа. */
export const FINAL_CUE: Readonly<Record<DemoPhase, DemoCue>> = {
  0: "linked",
  1: "pick",
  2: "playing",
};

export const nextPhase = (p: DemoPhase): DemoPhase =>
  p === 2 ? 0 : ((p + 1) as DemoPhase);
