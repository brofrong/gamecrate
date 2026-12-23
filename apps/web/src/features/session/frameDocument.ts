/**
 * Подписка на документ iframe стрима; переставляется на каждую его загрузку. `attach` возвращает
 * отписку. Документ недоступен (чужой origin, выгрузка) — ждём следующего `load`.
 */
export function onFrameDocument(
  frame: HTMLIFrameElement,
  attach: (doc: Document) => () => void,
): () => void {
  let detach = () => {};
  const reattach = () => {
    detach();
    detach = () => {};
    try {
      const doc = frame.contentDocument;
      if (doc !== null) detach = attach(doc);
    } catch {
      // см. выше.
    }
  };
  reattach();
  frame.addEventListener("load", reattach);
  return () => {
    frame.removeEventListener("load", reattach);
    detach();
  };
}
