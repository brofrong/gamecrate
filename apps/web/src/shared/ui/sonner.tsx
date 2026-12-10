import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * Куда рендерить тосты: элемент в полном экране страницы (полный экран
 * показывает только его поддерево — тост в `body` не виден, например
 * «Вася подключился» над `<main>` плеера) или `body`. iframe в полном экране
 * своих детей не показывает — тогда `body`. Обновляется по `fullscreenchange`.
 */
export function useToastContainer(): HTMLElement | null {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const update = () => {
      const full = document.fullscreenElement;
      setContainer(
        full instanceof HTMLElement && !(full instanceof HTMLIFrameElement)
          ? full
          : document.body,
      );
    };
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  return container;
}

/**
 * Тосты (shadcn/ui sonner); тема всегда тёмная — светлой темы у приложения нет.
 * Порталом в `useToastContainer`: один `Toaster` на страницу, видимый и в
 * полном экране. При смене контейнера `Toaster` монтируется заново: тосты,
 * открытые в этот момент, пропадают (sonner держит их в состоянии `Toaster`).
 */
const Toaster = (props: ToasterProps) => {
  const container = useToastContainer();
  if (container === null) return null;
  return createPortal(
    <Sonner
      theme="dark"
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as React.CSSProperties
      }
      {...props}
    />,
    container,
  );
};

export { Toaster };
