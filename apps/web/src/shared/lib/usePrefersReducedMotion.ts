import { matchesMedia, useMediaQuery } from "./useMediaQuery";

const QUERY = "(prefers-reduced-motion: reduce)";

export const prefersReducedMotion = (): boolean => matchesMedia(QUERY);

export const usePrefersReducedMotion = (): boolean => useMediaQuery(QUERY);
