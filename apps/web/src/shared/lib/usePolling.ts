// Скрытая вкладка не опрашивает; вернулись на неё — перезапрос сразу.
// `enabled: false` — когда тот же атом уже опрашивает другой вызов в компоненте: `Atom.family`
// отдаёт один объект на одинаковый аргумент, хук нельзя звать условно, а два интервала опрашивали
// бы вдвое чаще.
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { Atom } from "effect/reactivity";
import { useEffect } from "react";

export function usePolling<A>(
  atom: Atom.Atom<A>,
  ms = 5000,
  enabled = true,
): void {
  const refresh = useAtomRefresh(atom);

  useEffect(() => {
    if (!enabled) return;
    const visible = () => document.visibilityState === "visible";
    const timer = setInterval(() => {
      if (visible()) refresh();
    }, ms);
    const onVisibility = () => {
      if (visible()) refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh, ms, enabled]);
}

export function usePolledValue<A>(
  atom: Atom.Atom<A>,
  ms = 5000,
  enabled = true,
): A {
  const value = useAtomValue(atom);
  usePolling(atom, ms, enabled);
  return value;
}
