// Строка — версия (сборка) игры в общей библиотеке облачных серверов: у одной игры
// их может быть несколько, пока старую держат сессии или её не вытеснил LRU.
import type { AdminGames, AdminSharedVersion } from "@cg/rpc";
import { DeleteVersionCell } from "@/features/admin/DeleteGameCell";
import { Badge } from "@/shared/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import {
  formatAmountLike,
  formatBytes,
  formatShortDate,
  formatUsage,
} from "@/features/admin/adminFormat";
import { cn } from "@/shared/lib/utils";

type Shared = NonNullable<AdminGames["shared"]>;

function SharedLibraryTable({
  versions,
  onDelete,
}: {
  versions: ReadonlyArray<AdminSharedVersion>;
  onDelete: (version: AdminSharedVersion) => void;
}) {
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Игра</th>
            <th className={th}>Версия</th>
            <th className={th}>Размер</th>
            <th className={th}>Последний запуск</th>
            <th className={th}>Запусков</th>
            <th className={th}>В сессиях</th>
            <th className={th}>Устарела</th>
            <th className={th} aria-label="Действия" />
          </tr>
        </thead>
        <tbody>
          {versions.map((version) => (
            <tr key={version.id} className="border-t">
              <td className={td}>
                <div className="flex flex-col gap-0.5">
                  <span>{version.name}</span>
                  {!version.deleting && version.deleteError !== null && (
                    <span className="text-xs text-destructive">
                      {`Не удалось удалить: ${version.deleteError}`}
                    </span>
                  )}
                </div>
              </td>
              <td className={cn(td, "whitespace-nowrap")}>{version.buildId}</td>
              <td className={cn(td, "whitespace-nowrap")}>
                {formatBytes(version.sizeBytes)}
              </td>
              <td
                className={cn(
                  td,
                  "whitespace-nowrap",
                  version.lastLaunchAt === null && "text-muted-foreground",
                )}
              >
                {version.lastLaunchAt === null
                  ? "—"
                  : formatShortDate(version.lastLaunchAt)}
              </td>
              <td className={td}>{version.launches}</td>
              <td className={td}>{version.activeSessions}</td>
              <td className={td}>
                {version.stale && <Badge variant="secondary">устарела</Badge>}
              </td>
              <td className={cn(td, "text-right")}>
                <DeleteVersionCell version={version} onDelete={onDelete} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SharedLibraryCard({
  shared,
  onDelete,
}: {
  shared: Shared;
  onDelete: (version: AdminSharedVersion) => void;
}) {
  return (
    <Card>
      <CardHeader className="flex items-center justify-between">
        <CardTitle>Общая библиотека</CardTitle>
        <span className="text-sm text-muted-foreground">
          {`занято ${formatUsage(shared.usedBytes, shared.totalBytes)} · свободно ${formatAmountLike(shared.totalBytes - shared.usedBytes, shared.totalBytes)}`}
        </span>
      </CardHeader>
      <CardContent>
        {shared.versions.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            В общей библиотеке игр нет
          </p>
        ) : (
          <SharedLibraryTable versions={shared.versions} onDelete={onDelete} />
        )}
      </CardContent>
    </Card>
  );
}
