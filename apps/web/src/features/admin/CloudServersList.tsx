// Запрошенное удаление показываем текстом без кнопки: повторный запрос ничего не меняет
// (`deleteCloudServer` в `apps/api`).
import type { AdminCloudServer } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Exit } from "effect";
import * as React from "react";
import { toast } from "sonner";
import { logsLink } from "@/features/admin/logsSearch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  cloudServerStateLabel,
  formatDuration,
} from "@/features/admin/adminFormat";
import { cn } from "@/shared/lib/utils";
import {
  adminDeleteCloudServerArgs,
  adminDeleteCloudServerAtom,
} from "@/features/admin/rpc";

/**
 * `server` — какой сервер спрашиваем, `null` — диалог закрыт. Занятый сервер
 * удаляется только после освобождения, вопрос об этом предупреждает.
 */
function DeleteServerDialog({
  server,
  onClose,
}: {
  server: AdminCloudServer | null;
  onClose: () => void;
}) {
  const deleteServer = useAtomSet(adminDeleteCloudServerAtom, {
    mode: "promiseExit",
  });

  const onConfirm = async () => {
    if (server === null) return;
    const exit = await deleteServer(adminDeleteCloudServerArgs(server.id));
    if (Exit.isFailure(exit)) toast.error("Не удалось удалить сервер");
    else if (exit.value === "notFound") toast.error("Сервер уже не найден");
    else toast.success(`${server.name}: удаление запрошено`);
  };

  return (
    <AlertDialog
      open={server !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {server?.busy
              ? "Сервер занят — удалится, когда освободится. Удалить?"
              : "Удалить сервер сейчас?"}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Отменить нельзя — новый сервер снова придётся ждать несколько минут.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Отмена</AlertDialogCancel>
          <AlertDialogAction onClick={() => void onConfirm()}>
            Удалить
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** «12 мин», «1 ч 5 мин» — сколько сервер уже существует (как возраст воркера). */
const age = (server: AdminCloudServer, now: number) =>
  formatDuration(now - Date.parse(server.createdAt));

export function CloudServersList({
  servers,
  now,
}: {
  servers: ReadonlyArray<AdminCloudServer>;
  /** Текущее время, мс — для столбца «Возраст». */
  now: number;
}) {
  const [deleteTarget, setDeleteTarget] =
    React.useState<AdminCloudServer | null>(null);

  if (servers.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">Облачных серверов нет</p>
    );
  }

  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Имя</th>
            <th className={th}>Состояние</th>
            <th className={th}>Возраст</th>
            <th className={th}>IP</th>
            <th className={th} aria-label="Занятость" />
            <th className={th} aria-label="Логи" />
            <th className={th} aria-label="Действия" />
          </tr>
        </thead>
        <tbody>
          {servers.map((server) => (
            <tr key={server.id} className="border-t">
              <td className={td}>
                <div className="flex flex-wrap items-center gap-2">
                  <span>{server.name}</span>
                  {/* Режим запомнен у сервера при создании, галочка в настройках его не меняет. */}
                  {server.sharedLibrary && (
                    <Badge variant="secondary">общая библиотека</Badge>
                  )}
                </div>
              </td>
              <td className={td}>
                <Badge
                  variant={
                    server.state === "failed" ? "destructive" : "outline"
                  }
                >
                  {cloudServerStateLabel(server.state)}
                </Badge>
                {/* `error` только у упавших: у живых он может остаться от прошлого. */}
                {server.state === "failed" && server.error !== null && (
                  <p className="mt-1 max-w-xs text-xs break-words text-destructive">
                    {server.error}
                  </p>
                )}
              </td>
              <td className={cn(td, "whitespace-nowrap")}>
                {age(server, now)}
              </td>
              <td className={cn(td, "text-muted-foreground")}>
                {server.publicIp ?? "—"}
              </td>
              <td className={td}>
                {server.busy && <Badge variant="secondary">занят</Badge>}
              </td>
              <td className={td}>
                <Button variant="ghost" size="sm" asChild>
                  <Link
                    to="/admin"
                    search={logsLink(
                      { cloud: server.name },
                      server.createdAt,
                      server.deletedAt,
                    )}
                  >
                    Логи
                  </Link>
                </Button>
              </td>
              <td className={cn(td, "text-right")}>
                {server.deleteRequested ? (
                  <span className="text-sm text-muted-foreground">
                    удаление запрошено
                  </span>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive dark:border-destructive/50"
                    onClick={() => setDeleteTarget(server)}
                  >
                    Удалить сейчас
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <DeleteServerDialog
        server={deleteTarget}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
