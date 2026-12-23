import type { SessionView } from "@cg/rpc";
import { useEffect, useState } from "react";
import { useDownloadSample } from "@/features/session/downloadSample";
import { type SessionCard, sessionCard } from "@/features/session/sessionCard";
import { receivedAt } from "@/shared/lib/receivedAt";

const TICK_MS = 1_000;

/** Карточка сессии, которая сама тикает: таймер, отсчёты и заливка. */
export function useSessionCard(view: SessionView | null): SessionCard | null {
  const [, tick] = useState(0);
  const active = view !== null;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick((n) => n + 1), TICK_MS);
    return () => clearInterval(timer);
  }, [active]);

  const now = Date.now();
  const received = view === null ? now : receivedAt(view);
  const serverNow = view?.timing?.serverNow;
  const nowServerMs =
    serverNow === undefined ? now : now + (Date.parse(serverNow) - received);
  const sample = useDownloadSample(
    view?.installStage === "downloading" ? view.installPercent : null,
    nowServerMs,
  );
  if (view === null) return null;
  return sessionCard(view, {
    nowServerMs,
    sinceReceivedMs: Math.max(0, now - received),
    sample,
  });
}
