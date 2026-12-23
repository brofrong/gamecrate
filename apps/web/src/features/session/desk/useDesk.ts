import { useMediaQuery } from "@/shared/lib/useMediaQuery";

/** Меньше — игра между панелями слишком мелкая; пальцем управляют кнопками поверх игры. */
export const DESK_QUERY =
  "(min-width: 1100px) and (min-height: 560px) and (pointer: fine)";

export const useDeskFits = (): boolean => useMediaQuery(DESK_QUERY);
