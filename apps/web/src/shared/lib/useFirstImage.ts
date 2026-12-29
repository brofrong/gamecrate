import { useState } from "react";

/**
 * Первый адрес из `sources`, который ещё не ответил ошибкой; `undefined` — не осталось ни одного.
 * Пустая строка пропускается: `<img src="">` не вызывает `onError` и застрял бы без картинки.
 */
export function useFirstImage(
  sources: ReadonlyArray<string | null | undefined>,
) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const src = sources.find(
    (url): url is string => url != null && url !== "" && !failed.has(url),
  );
  const onError = () => {
    if (src !== undefined) setFailed((known) => new Set(known).add(src));
  };
  return { src, onError };
}
