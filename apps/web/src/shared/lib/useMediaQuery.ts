// matchMedia читаем при вызове, а не при импорте: тесты подменяют его после загрузки модуля.
import { useEffect, useState } from "react";

const find = (query: string) =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(query)
    : undefined;

/** Без `matchMedia` — `false`. */
export const matchesMedia = (query: string): boolean =>
  find(query)?.matches ?? false;

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => matchesMedia(query));

  useEffect(() => {
    const mql = find(query);
    if (!mql) return;
    const update = () => setMatches(mql.matches);
    update();
    mql.addEventListener("change", update);
    return () => mql.removeEventListener("change", update);
  }, [query]);

  return matches;
}
