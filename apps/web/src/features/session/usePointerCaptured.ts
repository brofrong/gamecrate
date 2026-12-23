import { type RefObject, useEffect, useState } from "react";
import { onFrameDocument } from "@/features/session/frameDocument";

/** Мышь захвачена игрой. `present` — iframe на странице: он появляется позже самого экрана. */
export function usePointerCaptured(
  frameRef: RefObject<HTMLIFrameElement | null>,
  present: boolean,
): boolean {
  const [captured, setCaptured] = useState(false);
  useEffect(() => {
    const frame = frameRef.current;
    if (!present || frame === null) return;
    return onFrameDocument(frame, (doc) => {
      const sync = () => setCaptured(doc.pointerLockElement != null);
      sync();
      doc.addEventListener("pointerlockchange", sync);
      return () => {
        doc.removeEventListener("pointerlockchange", sync);
        setCaptured(false);
      };
    });
  }, [frameRef, present]);
  return captured;
}
