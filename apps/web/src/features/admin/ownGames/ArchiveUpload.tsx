import {
  OWN_ARCHIVE_MAX_BYTES,
  OwnGameCommand,
  ownArchiveFormatOf,
} from "@cg/rpc";
import { Schema } from "effect";
import { formatBytes, formatUsage } from "@/features/admin/adminFormat";
import { Field, inputClass } from "./CardFields";

const isCommand = Schema.is(OwnGameCommand);

/** Команда, которую примет `startUpload`, — после обрезки пробелов по краям. */
export const isValidCommand = (command: string): boolean =>
  isCommand(command.trim());

export function CommandField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (command: string) => void;
  disabled?: boolean;
}) {
  return (
    <Field
      label="Команда запуска"
      hint="Путь к файлу внутри архива и аргументы, например «bin/game --fullscreen». Пусто — в корне архива есть свой исполняемый run."
      error={
        isValidCommand(value)
          ? null
          : "Одна строка, путь внутри архива: без «/» в начале и без «..»"
      }
    >
      {(id) => (
        <input
          id={id}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
          className={`${inputClass} font-mono`}
        />
      )}
    </Field>
  );
}

/** Причина, по которой api не примет архив (`badFormat`/`tooLarge`), — до загрузки. */
export const archiveError = (file: File): string | null => {
  if (ownArchiveFormatOf(file.name) === undefined)
    return "Нужен архив .tar.gz, .tar.zst или .zip";
  if (file.size > OWN_ARCHIVE_MAX_BYTES)
    return `Архив больше ${formatBytes(OWN_ARCHIVE_MAX_BYTES)}`;
  if (file.size === 0) return "Архив пустой";
  return null;
};

/** Выбор файла архива и полоса загрузки; `sentBytes: null` — загрузка не идёт. */
export function ArchiveUpload({
  file,
  onFile,
  sentBytes,
  disabled,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
  sentBytes: number | null;
  disabled?: boolean;
}) {
  const error = file === null ? null : archiveError(file);
  return (
    <div className="flex flex-col gap-2">
      <Field
        label="Архив игры"
        hint="Корень архива — папка игры (или одна папка с ней). Части по 64 МБ, загрузку можно продолжить на странице игры."
        error={error}
      >
        {(id) => (
          <input
            id={id}
            type="file"
            accept=".tar.gz,.tar.zst,.zip"
            disabled={disabled}
            onChange={(event) => onFile(event.currentTarget.files?.[0] ?? null)}
            className={`${inputClass} py-1.5 file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-medium`}
          />
        )}
      </Field>
      {file !== null && error === null && sentBytes !== null && (
        <div className="flex flex-col gap-1">
          <div
            role="progressbar"
            aria-label="Загрузка архива"
            aria-valuemin={0}
            aria-valuemax={file.size}
            aria-valuenow={sentBytes}
            className="h-2 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full bg-primary transition-[width]"
              style={{ width: `${(100 * sentBytes) / file.size}%` }}
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatUsage(sentBytes, file.size)}
          </span>
        </div>
      )}
    </div>
  );
}
