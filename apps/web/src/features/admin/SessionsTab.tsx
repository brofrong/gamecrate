import type { AdminSession } from "@cg/rpc";
import * as React from "react";
import { AdminSessionsTable } from "@/features/admin/AdminSessionsTable";
import { Polled } from "@/features/admin/Polled";
import { SessionHealthDialog } from "@/features/admin/SessionHealthDialog";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  formatShortDate,
  sessionStageLabel,
} from "@/features/admin/adminFormat";
import { usePolledValue } from "@/shared/lib/usePolling";
import { cn } from "@/shared/lib/utils";
import { adminSessionsAtom } from "@/features/admin/rpc";

/** Статус строки истории: `failed` — причина красным бейджем, иначе — этап нейтральным. */
function HistoryStatus({ session }: { session: AdminSession }) {
  if (session.state === "failed") {
    return (
      <Badge variant="destructive" className="whitespace-normal">
        {session.failReason ?? "причина не записана"}
      </Badge>
    );
  }
  return (
    <Badge variant="outline">
      {sessionStageLabel(session.state, session.stage, session.steamDialog)}
    </Badge>
  );
}

function HistoryTable({
  sessions,
  onHealth,
}: {
  sessions: ReadonlyArray<AdminSession>;
  onHealth: (session: AdminSession) => void;
}) {
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Когда</th>
            <th className={th}>Игрок</th>
            <th className={th}>Игра</th>
            <th className={th}>Статус</th>
            <th className={th} aria-label="Лаги" />
          </tr>
        </thead>
        <tbody>
          {sessions.map((session) => (
            <tr key={session.id} className="border-t">
              <td className={cn(td, "whitespace-nowrap text-muted-foreground")}>
                {formatShortDate(session.endedAt ?? session.createdAt)}
              </td>
              <td className={td}>{session.userName}</td>
              <td className={td}>{session.gameName}</td>
              <td className={td}>
                <HistoryStatus session={session} />
              </td>
              <td className={cn(td, "text-right")}>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onHealth(session)}
                >
                  Лаги
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SessionsTab({
  onStop,
}: {
  onStop: (sessionId: string) => void;
}) {
  // При `failedOnly = false` история — тот же атом, что «Сейчас идут» (`Atom.family`
  // отдаёт один объект на одинаковый аргумент): второй опрос на него выключен, иначе
  // запросы шли бы вдвое чаще.
  const [failedOnly, setFailedOnly] = React.useState(false);
  const [healthOf, setHealthOf] = React.useState<AdminSession | null>(null);

  const activeAtom = adminSessionsAtom(false);
  const active = usePolledValue(activeAtom);

  const historyAtom = adminSessionsAtom(failedOnly);
  const history = usePolledValue(historyAtom, 5000, historyAtom !== activeAtom);

  // Опрос перерисовывает вкладку раз в 5 с — «Идёт» и «Ввод» в таблице считаются от этого.
  const now = Date.now();

  return (
    <div className="flex flex-col gap-6">
      <SessionHealthDialog
        session={healthOf}
        onClose={() => setHealthOf(null)}
      />
      <Card>
        <CardHeader>
          <CardTitle>Сейчас идут</CardTitle>
        </CardHeader>
        <CardContent>
          <Polled
            result={active}
            error="Не удалось загрузить сессии"
            skeleton={<Skeleton className="h-24 w-full" />}
          >
            {(value) =>
              value.active.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Сейчас никто не играет
                </p>
              ) : (
                <AdminSessionsTable
                  sessions={value.active}
                  now={now}
                  showWorker
                  onHealth={setHealthOf}
                  onStop={onStop}
                />
              )
            }
          </Polled>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex items-center justify-between">
          <CardTitle>История за 7 дней</CardTitle>
          <Button
            type="button"
            variant={failedOnly ? "default" : "outline"}
            size="sm"
            aria-pressed={failedOnly}
            onClick={() => setFailedOnly((value) => !value)}
          >
            Только сбои
          </Button>
        </CardHeader>
        <CardContent>
          <Polled
            result={history}
            error="Не удалось загрузить историю"
            skeleton={<Skeleton className="h-24 w-full" />}
          >
            {(value) =>
              value.recent.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {failedOnly ? "Сбоев не было" : "За 7 дней сессий не было"}
                </p>
              ) : (
                <HistoryTable sessions={value.recent} onHealth={setHealthOf} />
              )
            }
          </Polled>
        </CardContent>
      </Card>
    </div>
  );
}
