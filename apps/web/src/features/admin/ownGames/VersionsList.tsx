import { OWN_UPLOAD_PART_BYTES, type AdminOwnGameVersion } from "@cg/rpc";
import { LoaderCircle } from "lucide-react";
import * as React from "react";
import { formatBytes, formatShortDate } from "@/features/admin/adminFormat";
import { pluralize } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";

/**
 * Досылать можно только открытую загрузку: с `uploadedAt` части уже собраны в объект и
 * версия ждёт проверки хеша.
 */
export const canResume = (version: AdminOwnGameVersion): boolean =>
  version.state === "uploading" && version.uploadedAt === null;

const stateLabel = (version: AdminOwnGameVersion, current: string | null) => {
  switch (version.state) {
    case "ready":
      return version.version === current ? "Текущая" : "Готова";
    case "failed":
      return "Ошибка";
    case "uploading": {
      if (!canResume(version)) return "Проверяется";
      const parts = Math.max(
        1,
        Math.ceil(version.sizeBytes / OWN_UPLOAD_PART_BYTES),
      );
      return `Загружается: ${version.uploadedParts} из ${parts} ${pluralize(parts, "части", "частей", "частей")}`;
    }
  }
};

/** Загрузка, которую сейчас ведёт эта страница; `versionId: null` — версия ещё не заведена. */
export type ActiveUpload = {
  readonly kind: "new" | "resume";
  readonly versionId: string | null;
  readonly step: string;
  readonly sentBytes: number | null;
  readonly sizeBytes: number;
};

function ResumeButton({
  version,
  disabled,
  onFile,
}: {
  version: AdminOwnGameVersion;
  disabled: boolean;
  onFile: (file: File) => void;
}) {
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".tar.gz,.tar.zst,.zip"
        aria-label={`Файл для версии ${version.version}`}
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file !== undefined) onFile(file);
        }}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        Продолжить
      </Button>
    </>
  );
}

/** Версии пакета, новые сверху; у незаконченной загрузки — «Продолжить» и «Отменить загрузку». */
export function VersionsList({
  versions,
  current,
  active,
  busy,
  errors,
  onResume,
  onCancel,
}: {
  versions: ReadonlyArray<AdminOwnGameVersion>;
  current: string | null;
  active: ActiveUpload | null;
  /** Идёт загрузка или отмена: вторую параллельно не начинаем. */
  busy: boolean;
  /** Ошибка «Продолжить»/«Отменить» по id версии. */
  errors: Readonly<Record<string, string>>;
  onResume: (version: AdminOwnGameVersion, file: File) => void;
  onCancel: (version: AdminOwnGameVersion) => void;
}) {
  if (versions.length === 0)
    return <p className="text-sm text-muted-foreground">Версий пока нет</p>;
  return (
    <ul className="flex flex-col divide-y">
      {[...versions].reverse().map((version) => {
        const running =
          active !== null && active.versionId === version.id ? active : null;
        const error = errors[version.id];
        return (
          <li key={version.id} className="flex flex-col gap-1 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="font-medium">Версия {version.version}</span>
              <span
                className={cn(
                  version.state === "failed"
                    ? "text-destructive"
                    : "text-muted-foreground",
                )}
              >
                {stateLabel(version, current)}
              </span>
              <span className="text-muted-foreground">
                {version.fileName} · {formatBytes(version.sizeBytes)} ·{" "}
                {formatShortDate(version.createdAt)}
              </span>
              {canResume(version) && (
                <span className="ml-auto flex gap-2">
                  <ResumeButton
                    version={version}
                    disabled={busy}
                    onFile={(file) => onResume(version, file)}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy && running === null}
                    onClick={() => onCancel(version)}
                  >
                    Отменить загрузку
                  </Button>
                </span>
              )}
            </div>
            {version.error !== null && (
              <p className="text-xs text-destructive">{version.error}</p>
            )}
            {running !== null && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3 animate-spin" />
                {running.step}
                {running.sentBytes !== null &&
                  ` ${formatBytes(running.sentBytes)} из ${formatBytes(running.sizeBytes)}`}
              </p>
            )}
            {error !== undefined && (
              <p className="text-xs text-destructive">{error}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
