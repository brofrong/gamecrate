import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useSiteEvent } from "./useSiteEvent";

const CODE =
  "ArrowUp ArrowUp ArrowDown ArrowDown ArrowLeft ArrowRight ArrowLeft ArrowRight KeyB KeyA";
const LENGTH = CODE.split(" ").length;

/** Своя игра и чужая: там эти клавиши — управление. */
const IN_GAME = /^\/(session|w)\//;

const isTyping = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable]") !== null;

export function KonamiCode() {
  const router = useRouter();
  const found = useSiteEvent();
  useEffect(() => {
    let typed: Array<string> = [];
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      if (
        isTyping(event.target) ||
        IN_GAME.test(router.state.location.pathname)
      ) {
        typed = [];
        return;
      }
      // `code`, а не `key`: на русской раскладке B и A — это «и» и «ф».
      typed = [...typed, event.code].slice(-LENGTH);
      if (typed.join(" ") !== CODE) return;
      typed = [];
      void found("konami");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [router, found]);
  return null;
}
