import type { AdminSession, SessionHealth } from "@cg/rpc";
import { useMemo } from "react";
import {
  formatMoscowClock,
  formatShortDate,
} from "@/features/admin/adminFormat";
import { Polled } from "@/features/admin/Polled";
import { adminSessionHealthAtom } from "@/features/admin/rpc";
import { SessionHealthChart } from "@/features/admin/SessionHealthChart";
import {
  healthCells,
  healthShares,
  healthSpans,
} from "@/features/admin/sessionHealthModel";
import { lagKinds, lagTitles } from "@/shared/lib/lag";
import { usePolledValue } from "@/shared/lib/usePolling";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Skeleton } from "@/shared/ui/skeleton";

const POLL_MS = 10_000;

const percent = (share: number) =>
  share > 0 && share < 0.01 ? "меньше 1 %" : `${Math.round(share * 100)} %`;

function Health({ health }: { health: SessionHealth }) {
  const cells = useMemo(() => healthCells(health), [health]);
  const spans = useMemo(() => healthSpans(cells), [cells]);
  const shares = useMemo(() => healthShares(cells), [cells]);
  if (cells.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        Замеров нет: игрок не дошёл до игры или сессия старше 30 дней.
      </p>
    );
  return (
    <div className="grid gap-5">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {lagKinds.map((kind) => (
          <div key={kind}>
            <dt className="text-xs text-muted-foreground">{lagTitles[kind]}</dt>
            <dd className="text-lg font-semibold">
              {percent(shares[kind])}
              <span className="text-xs font-normal text-muted-foreground">
                {" "}
                времени
              </span>
            </dd>
          </div>
        ))}
      </dl>
      {health.game.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Сервер не прислал кадры игры, поэтому лаги самой игры здесь не видны.
        </p>
      )}
      <SessionHealthChart cells={cells} />
      <section className="grid gap-2">
        <h3 className="text-sm font-medium">Плохие места</h3>
        {spans.length === 0 ? (
          <p className="text-sm text-muted-foreground">Лагов не было</p>
        ) : (
          <ul className="grid max-h-60 gap-1 overflow-y-auto text-sm">
            {spans.map(({ kind, from, to, text }) => (
              <li key={`${kind}/${from}`} className="flex gap-3">
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {formatMoscowClock(from)}–{formatMoscowClock(to)}
                </span>
                {text}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Loaded({ session }: { session: AdminSession }) {
  // У законченной сессии замеры уже не меняются.
  const result = usePolledValue(
    adminSessionHealthAtom(session.id),
    POLL_MS,
    session.endedAt === null,
  );
  return (
    <Polled
      result={result}
      error="Не удалось загрузить замеры"
      skeleton={<Skeleton className="h-80 w-full" />}
    >
      {(health) => <Health health={health} />}
    </Polled>
  );
}

/** `null` — диалог закрыт. */
export function SessionHealthDialog({
  session,
  onClose,
}: {
  session: AdminSession | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={session !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
        {session !== null && (
          <>
            <DialogHeader>
              <DialogTitle>Лаги: {session.gameName}</DialogTitle>
              <DialogDescription>
                {session.userName} · {formatShortDate(session.createdAt)}
                {session.workerId !== null && ` · ${session.workerId}`}
              </DialogDescription>
            </DialogHeader>
            <Loaded session={session} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
