import { useEffect, useRef, useState } from "react";
import type { ShareController } from "./useShare";

const COPIED_MS = 2_000;

export const linkOf = (code: string) => `${window.location.origin}/w/${code}`;

/** Создание ссылки не удалось — тост уже показал `create`, поле с адресом не нужно. */
class CreateFailed extends Error {}

/**
 * Адрес на экране не показываем, только копируем. Первый клик заводит ссылку и пишет в буфер
 * в том же жесте: обещание адреса уходит в `ClipboardItem`, иначе Safari откажет в записи после
 * ответа сервера. Буфер отказал или его нет — адрес в поле, выделен.
 */
export function useCopyLink(
  code: string | null,
  create: ShareController["create"],
) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  // Растёт с каждым отказом буфера: поле показано и выделяется заново на каждый клик.
  const [manual, setManual] = useState(0);
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (manual > 0) field.current?.select();
  }, [manual]);

  /** Записать адрес в буфер; `code === null` — сначала завести ссылку. */
  const write = async () => {
    // Нет `navigator.clipboard` (страница не по HTTPS) — TypeError, как и отказ.
    if (code !== null) return navigator.clipboard.writeText(linkOf(code));
    const link = create().then((created) => {
      if (created === null) throw new CreateFailed();
      return linkOf(created);
    });
    if (typeof ClipboardItem !== "undefined") {
      try {
        const blob = link.then(
          (text) => new Blob([text], { type: "text/plain" }),
        );
        return await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": blob }),
        ]);
      } catch (error) {
        if (error instanceof CreateFailed) throw error;
        // Браузер без обещаний в `ClipboardItem` — пробуем обычной записью ниже.
      }
    }
    return navigator.clipboard.writeText(await link);
  };

  /** `true` — адрес в буфере. */
  const copy = async (): Promise<boolean> => {
    setBusy(true);
    try {
      await write();
      setCopied(true);
      return true;
    } catch (error) {
      if (!(error instanceof CreateFailed)) setManual((n) => n + 1);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { copied, busy, manual, field, copy };
}
