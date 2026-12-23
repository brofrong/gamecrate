import { matchesMedia } from "@/shared/lib/useMediaQuery";

export const ANY_TOUCH = "(any-pointer: coarse)";
/** Телефон и планшет — и тогда, когда к ним подключили стилус или мышь. */
export const PRIMARY_TOUCH = "(pointer: coarse)";
export const LANDSCAPE = "(orientation: landscape)";

export const anyTouch = (): boolean => matchesMedia(ANY_TOUCH);

export const primaryTouch = (): boolean => matchesMedia(PRIMARY_TOUCH);

/** Сенсорный экран без мыши. */
export const touchOnly = (): boolean =>
  primaryTouch() && !matchesMedia("(any-pointer: fine)");
