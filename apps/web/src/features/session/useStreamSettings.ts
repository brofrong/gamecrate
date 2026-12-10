// `useStreamSettingsState` отделена от атомов, чтобы тестироваться без сети.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { defaultStreamSettings, type StreamSettings } from "@cg/rpc";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  saveStreamSettingsArgs,
  saveStreamSettingsAtom,
  streamSettingsAtom,
} from "@/features/session/rpc";

/** Сколько ждать после последней правки, прежде чем отправить сохранение. */
export const SAVE_DEBOUNCE_MS = 500;

export type StreamSettingsControl = {
  /** Текущие настройки: умолчания до загрузки, дальше — загруженные с учётом правок. */
  readonly settings: StreamSettings;
  /** Загруженное с сервера значение уже применено (раз; дальше его смена не перетирает правки). */
  readonly loaded: boolean;
  /** Применяет правку сразу (локально) и ставит debounced-сохранение (после загрузки). */
  readonly update: (patch: Partial<StreamSettings>) => void;
};

/**
 * `loaded` (`undefined` — ещё не пришло) принимается один раз: реактивность запроса не должна
 * перетирать правки игрока. До принятия правки в аккаунт не пишутся — сохраняется только целая
 * запись, и из умолчаний она молча перетёрла бы сохранённое; при принятии — один раз
 * `{ ...loaded, ...правки }`. Загрузка не пришла — правки живут до конца страницы. Отказ `save`
 * не откатывает настройку (она уже у стрима) — только предупреждение в консоли без значений.
 */
export function useStreamSettingsState(
  loaded: StreamSettings | undefined,
  save: (settings: StreamSettings) => Promise<unknown>,
): StreamSettingsControl {
  const [settings, setSettings] = useState<StreamSettings>(
    defaultStreamSettings,
  );
  const [isLoaded, setIsLoaded] = useState(false);
  const adoptedRef = useRef(false);
  const editsRef = useRef<Partial<StreamSettings>>({});
  // Последнее значение, считается вне апдейтеров `setSettings` (они должны быть чистыми:
  // StrictMode вызывает их дважды) — из него же берут сохранение таймер и сброс при уходе.
  const currentRef = useRef<StreamSettings>(defaultStreamSettings);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;

  const flush = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    saveRef.current(currentRef.current).catch(() => {
      console.warn("Stream settings not saved");
    });
  }, []);

  const scheduleSave = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(flush, SAVE_DEBOUNCE_MS);
  }, [flush]);

  useEffect(() => {
    if (loaded === undefined || adoptedRef.current) return;
    adoptedRef.current = true;
    const merged = { ...loaded, ...editsRef.current };
    currentRef.current = merged;
    setIsLoaded(true);
    setSettings(merged);
    if (Object.keys(editsRef.current).length > 0) scheduleSave();
    editsRef.current = {};
  }, [loaded, scheduleSave]);

  const update = useCallback(
    (patch: Partial<StreamSettings>) => {
      const next = { ...currentRef.current, ...patch };
      currentRef.current = next;
      setSettings(next);
      if (adoptedRef.current) scheduleSave();
      else editsRef.current = { ...editsRef.current, ...patch };
    },
    [scheduleSave],
  );

  // Несохранённая правка не теряется при уходе со страницы — сохраняем сразу без ожидания.
  // До принятия загруженного таймера нет, сбрасывать нечего.
  useEffect(
    () => () => {
      if (timerRef.current !== null) flush();
    },
    [flush],
  );

  return { settings, loaded: isLoaded, update };
}

/** Ошибка загрузки — умолчания. */

export function useStreamSettings(): StreamSettingsControl {
  const result = useAtomValue(streamSettingsAtom);
  const save = useAtomSet(saveStreamSettingsAtom, { mode: "promise" });
  const loaded = Option.getOrUndefined(AsyncResult.value(result));
  return useStreamSettingsState(loaded, (settings) =>
    save(saveStreamSettingsArgs(settings)),
  );
}
