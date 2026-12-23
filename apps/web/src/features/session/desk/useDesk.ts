import { useMediaQuery } from "@/shared/lib/useMediaQuery";

/** Меньше — игра между панелями слишком мелкая; пальцем управляют кнопками поверх игры. */
export const DESK_QUERY =
  "(min-width: 1100px) and (min-height: 560px) and (pointer: fine)";

/** На планшете под игрой слишком мало места — там прежние кнопки. */
export const PHONE_PORTRAIT_QUERY =
  "(orientation: portrait) and (max-width: 600px) and (pointer: coarse)";

export const PHONE_LANDSCAPE_QUERY =
  "(orientation: landscape) and (max-height: 500px) and (pointer: coarse)";

/** `wide` — панели слева и снизу, `phone` — под игрой на вертикальном телефоне. */
export type DeskMode = "wide" | "phone";

export const useDeskMode = (): DeskMode | null => {
  const wide = useMediaQuery(DESK_QUERY);
  const phone = useMediaQuery(PHONE_PORTRAIT_QUERY);
  return wide ? "wide" : phone ? "phone" : null;
};

export const usePhoneLandscape = (): boolean =>
  useMediaQuery(PHONE_LANDSCAPE_QUERY);
