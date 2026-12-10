import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Toaster as Sonner, type ToasterProps } from "sonner";

/**
 * Полный экран показывает только поддерево своего элемента — тост в `body` не виден. iframe в
 * полном экране своих детей не показывает — тогда `body`.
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
 * Тема всегда тёмная — светлой у приложения нет. При смене контейнера `Toaster` монтируется
 * заново, и открытые тосты пропадают: sonner держит их в своём состоянии.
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
