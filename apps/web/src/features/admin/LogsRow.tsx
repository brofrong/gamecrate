// Строка списка вкладки «Логи» (`LogsTab.tsx`): время с секундами, уровень цветом,
// источник (+ `stream`), короткие метки связанных объектов, текст; `fields` (если есть)
// раскрываются по клику на строку. Отдельный файл — чтобы `LogsTab.tsx` не разрастался.
import type { AdminLogLine, LogLevelName } from "@cg/rpc";
import * as React from "react";
import { cn } from "@/shared/lib/utils";

const LEVEL_CLASS: Readonly<Record<LogLevelName, string>> = {
  Info: "text-muted-foreground",
  Warn: "text-amber-500",
  Error: "text-destructive",
  Fatal: "text-destructive font-bold",
};

/** `ЧЧ:ММ:СС` местного времени — секунды важны в потоке логов, в отличие от `formatShortDate`. */
function formatLogTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Короткая метка id объекта — полный виден в `title` при наведении. */
const shortId = (id: string): string =>
  id.length > 8 ? `${id.slice(0, 8)}…` : id;

function ObjectLabels({ line }: { line: AdminLogLine }) {
  const parts: Array<{ key: string; label: string; value: string }> = [];
  if (line.workerId !== null) {
    parts.push({ key: "worker", label: "воркер", value: line.workerId });
  }
  if (line.cloudServer !== null) {
    parts.push({ key: "cloud", label: "облако", value: line.cloudServer });
  }
  if (line.sessionId !== null) {
    parts.push({ key: "session", label: "сессия", value: line.sessionId });
  }
  if (line.installJobId !== null) {
    parts.push({
      key: "install",
      label: "установка",
      value: line.installJobId,
    });
  }
  return (
    <>
      {parts.map((part) => (
        <span
          key={part.key}
          title={part.value}
          className="text-muted-foreground"
        >
          {`${part.label} ${shortId(part.value)}`}
        </span>
      ))}
    </>
  );
}

export function LogsRow({ line }: { line: AdminLogLine }) {
  const [expanded, setExpanded] = React.useState(false);
  const hasFields = line.fields !== null;

  return (
    <div
      role={hasFields ? "button" : undefined}
      tabIndex={hasFields ? 0 : undefined}
      onClick={hasFields ? () => setExpanded((v) => !v) : undefined}
      onKeyDown={
        hasFields
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") setExpanded((v) => !v);
            }
          : undefined
      }
      className={cn(
        "flex flex-wrap items-baseline gap-2 px-1 py-0.5",
        hasFields && "cursor-pointer hover:bg-muted/50",
      )}
    >
      <span className="text-muted-foreground">{formatLogTime(line.at)}</span>
      <span className={LEVEL_CLASS[line.level]}>{line.level}</span>
      <span className="text-muted-foreground">
        {line.stream === null ? line.source : `${line.source} (${line.stream})`}
      </span>
      <ObjectLabels line={line} />
      <span className="whitespace-pre-wrap break-all">{line.message}</span>
      {expanded && line.fields !== null && (
        <pre className="w-full whitespace-pre-wrap break-all text-muted-foreground">
          {JSON.stringify(line.fields, null, 2)}
        </pre>
      )}
    </div>
  );
}
