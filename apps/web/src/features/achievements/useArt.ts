// Рисунки — отдельный файл сборки: их больше ста, а нужны они только разделу и блоку лендинга.
import { useEffect, useSyncExternalStore } from "react";
import type { Art } from "./art/kit";

type ArtBook = Readonly<Record<string, Art>>;

let book: ArtBook | undefined;
let loading = false;
const listeners = new Set<() => void>();

const load = () => {
  if (book !== undefined || loading) return;
  loading = true;
  void import("./art").then(
    ({ art }) => {
      book = art;
      for (const notify of listeners) notify();
    },
    // После выкладки у старой вкладки этого файла на сервере уже нет — останется запасной знак.
    () => {
      loading = false;
    },
  );
};

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

/** `undefined` — ещё грузится или этот рисунок сайту неизвестен. */
export const useArt = (id: string | undefined): Art | undefined => {
  const current = useSyncExternalStore(subscribe, () => book);
  useEffect(load, []);
  return id !== undefined && current !== undefined && Object.hasOwn(current, id)
    ? current[id]
    : undefined;
};
