// Список монтируется только в раскрытом блоке: чтение атома и запускает `admin.cloud.archive`,
// а вкладка «Серверы» опрашивается раз в 5 с и не должна тянуть растущую историю.
import type { AdminCloudArchiveServer } from "@cg/rpc";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import * as React from "react";
import { Polled } from "@/features/admin/Polled";
import { logsLink } from "@/features/admin/logsSearch";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatDuration, formatShortDate } from "@/features/admin/adminFormat";
import { cn } from "@/shared/lib/utils";
import { adminCloudArchiveAtom } from "@/features/admin/rpc";

const lifetime = (server: AdminCloudArchiveServer) =>
  formatDuration(Date.parse(server.deletedAt) - Date.parse(server.createdAt));

function ArchiveTable({
  servers,
  total,
}: {
  servers: ReadonlyArray<AdminCloudArchiveServer>;
  total: number;
}) {
  if (servers.length === 0) {
    return <p className="text-sm text-muted-foreground">Архив пуст</p>;
  }
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Имя</th>
            <th className={th}>Воркер</th>
            <th className={th}>Создан</th>
            <th className={th}>Удалён</th>
            <th className={th}>Прожил</th>
            <th className={th}>Ошибка</th>
            <th className={th} aria-label="Логи" />
          </tr>
        </thead>
        <tbody>
          {servers.map((server) => (
            <tr key={server.id} className="border-t">
              <td className={td}>{server.name}</td>
              <td className={cn(td, "text-muted-foreground")}>
                {server.workerId ?? "—"}
              </td>
              <td className={cn(td, "whitespace-nowrap")}>
                {formatShortDate(server.createdAt)}
              </td>
              <td className={cn(td, "whitespace-nowrap")}>
                {formatShortDate(server.deletedAt)}
              </td>
              <td className={cn(td, "whitespace-nowrap")}>
                {lifetime(server)}
              </td>
              <td
                className={cn(
                  td,
                  "max-w-xs text-xs break-words text-destructive",
                )}
              >
                {server.error}
              </td>
              <td className={td}>
                <Button variant="ghost" size="sm" asChild>
                  <Link
                    to="/admin"
                    search={logsLink(
                      server.workerId === null
                        ? { cloud: server.name }
                        : { cloud: server.name, worker: server.workerId },
                      server.createdAt,
                      server.deletedAt,
                    )}
                  >
                    Логи
                  </Link>
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {total > servers.length && (
        <p className="mt-2 text-xs text-muted-foreground">
          {`Показаны последние ${servers.length} из ${total}`}
        </p>
      )}
    </div>
  );
}

function ArchiveList({ total }: { total: number }) {
  const result = useAtomValue(adminCloudArchiveAtom);
  return (
    <Polled
      result={result}
      error="Не удалось загрузить архив"
      skeleton={<Skeleton className="h-24 w-full" />}
    >
      {(servers) => <ArchiveTable servers={servers} total={total} />}
    </Polled>
  );
}

/** Удалённые облачные серверы; `count` приходит с `admin.cloud.get`, при 0 блока нет. */
export function CloudArchive({ count }: { count: number }) {
  const [open, setOpen] = React.useState(false);
  if (count === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        aria-expanded={open}
        className="flex items-center gap-1 self-start text-base font-semibold text-muted-foreground hover:text-foreground"
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight
          className={cn("size-4 transition-transform", open && "rotate-90")}
        />
        {`Архив (${count})`}
      </button>
      {open && <ArchiveList total={count} />}
    </div>
  );
}
