import type { AdminOwnGameCopy } from "@cg/rpc";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";

const COPY_STATE_LABELS: Record<AdminOwnGameCopy["state"], string> = {
  placing: "Раскладывается",
  ready: "Готова",
  failed: "Ошибка",
  removing: "Удаляется",
};

/** Где лежат копии пакета: место, версия, состояние; у `failed` — ошибка и «Повторить». */
export function CopiesTable({
  copies,
  retrying,
  onRetry,
}: {
  copies: ReadonlyArray<AdminOwnGameCopy>;
  /** id копий, для которых «Повторить» уже отправлено и ответа ещё нет. */
  retrying: ReadonlySet<string>;
  onRetry: (copy: AdminOwnGameCopy) => void;
}) {
  if (copies.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        Копий пока нет: они появятся, когда версия пройдёт проверку.
      </p>
    );
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Место</th>
            <th className={th}>Версия</th>
            <th className={th}>Состояние</th>
            <th className={th}>Ошибка</th>
            <th className={th} aria-label="Действия" />
          </tr>
        </thead>
        <tbody>
          {copies.map((copy) => (
            <tr key={copy.id} className="border-t">
              <td className={td}>{copy.placeName}</td>
              <td className={cn(td, "whitespace-nowrap")}>{copy.version}</td>
              <td
                className={cn(
                  td,
                  "whitespace-nowrap",
                  copy.state === "failed" && "text-destructive",
                )}
              >
                {COPY_STATE_LABELS[copy.state]}
              </td>
              <td className={cn(td, "text-destructive")}>{copy.error ?? ""}</td>
              <td className={cn(td, "text-right")}>
                {copy.state === "failed" && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={retrying.has(copy.id)}
                    onClick={() => onRetry(copy)}
                  >
                    Повторить
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
