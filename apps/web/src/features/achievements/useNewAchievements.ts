import { useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { unopenedAtom } from "@/features/achievements/rpc";

/** `undefined` — ещё неизвестно; при обрыве связи остаётся прошлое число. */
export const useUnopened = (): number | undefined =>
  Option.getOrUndefined(AsyncResult.value(useAtomValue(unopenedAtom)));

/** Есть ли что распечатать: точка в меню. */
export const useNewAchievements = (): boolean => (useUnopened() ?? 0) > 0;
