import type { OwnGameControl, OwnGameSource } from "@cg/rpc";
import { Plus, X } from "lucide-react";
import * as React from "react";
import { Button } from "@/shared/ui/button";

export const inputClass =
  "h-9 rounded-md border bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";

export type CardValues = {
  readonly name: string;
  readonly description: string;
  readonly controls: ReadonlyArray<OwnGameControl>;
  readonly sourceLabel: string;
  readonly sourceUrl: string;
};

export const emptyCard: CardValues = {
  name: "",
  description: "",
  controls: [],
  sourceLabel: "",
  sourceUrl: "",
};

/** Пустая ссылка — источника нет; без подписи подписью идёт сама ссылка. */
export const cardSource = (values: CardValues): OwnGameSource | null => {
  const url = values.sourceUrl.trim();
  if (url === "") return null;
  const label = values.sourceLabel.trim();
  return { label: label === "" ? url : label, url };
};

/** Строки «Управление» без действия игрокам не показываются — не отправляем их. */
export const cardControls = (
  values: CardValues,
): ReadonlyArray<OwnGameControl> =>
  values.controls
    .map((row) => ({
      action: row.action.trim(),
      keyboard: row.keyboard.trim(),
      gamepad: row.gamepad.trim(),
    }))
    .filter((row) => row.action !== "");

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: (id: string) => React.ReactNode;
}) {
  const id = React.useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children(id)}
      {hint !== undefined && (
        <p className="text-xs text-muted-foreground">{hint}</p>
      )}
      {error !== undefined && error !== null && (
        <p className="text-xs text-destructive">{error}</p>
      )}
    </div>
  );
}

const CONTROL_COLUMNS = [
  ["action", "Действие"],
  ["keyboard", "Клавиатура"],
  ["gamepad", "Геймпад"],
] as const;

/**
 * Поля карточки игры. `afterName` — место под полем «Название» (slug при создании: потом
 * он не меняется, поэтому в общих полях его нет).
 */
export function CardFields({
  values,
  onChange,
  afterName,
}: {
  values: CardValues;
  onChange: (values: CardValues) => void;
  afterName?: React.ReactNode;
}) {
  const set = <K extends keyof CardValues>(key: K, value: CardValues[K]) =>
    onChange({ ...values, [key]: value });
  const setControl = (
    index: number,
    key: keyof OwnGameControl,
    value: string,
  ) =>
    set(
      "controls",
      values.controls.map((row, i) =>
        i === index ? { ...row, [key]: value } : row,
      ),
    );

  return (
    <>
      <Field label="Название">
        {(id) => (
          <input
            id={id}
            value={values.name}
            onChange={(event) => set("name", event.currentTarget.value)}
            className={inputClass}
          />
        )}
      </Field>
      {afterName}
      <Field label="Описание" hint="Абзацы — через пустую строку.">
        {(id) => (
          <textarea
            id={id}
            rows={5}
            value={values.description}
            onChange={(event) => set("description", event.currentTarget.value)}
            className={`${inputClass} h-auto py-2`}
          />
        )}
      </Field>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Управление</legend>
        {values.controls.map((row, index) => (
          // Поля контролируемые, поэтому ключ-индекс при удалении строки ничего не путает.
          <div key={index} className="flex items-center gap-1.5">
            {CONTROL_COLUMNS.map(([key, label]) => (
              <input
                key={key}
                aria-label={`${label}, строка ${index + 1}`}
                placeholder={label}
                value={row[key]}
                onChange={(event) =>
                  setControl(index, key, event.currentTarget.value)
                }
                className={`${inputClass} min-w-0 flex-1`}
              />
            ))}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Удалить строку ${index + 1}`}
              onClick={() =>
                set(
                  "controls",
                  values.controls.filter((_, i) => i !== index),
                )
              }
            >
              <X />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() =>
            set("controls", [
              ...values.controls,
              { action: "", keyboard: "", gamepad: "" },
            ])
          }
        >
          <Plus />
          Добавить строку
        </Button>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Ссылка на источник" hint="Необязательно.">
          {(id) => (
            <input
              id={id}
              type="url"
              placeholder="https://"
              value={values.sourceUrl}
              onChange={(event) => set("sourceUrl", event.currentTarget.value)}
              className={inputClass}
            />
          )}
        </Field>
        <Field label="Подпись ссылки">
          {(id) => (
            <input
              id={id}
              placeholder="Ship of Harkinian (HarbourMasters)"
              value={values.sourceLabel}
              onChange={(event) =>
                set("sourceLabel", event.currentTarget.value)
              }
              className={inputClass}
            />
          )}
        </Field>
      </div>
    </>
  );
}
